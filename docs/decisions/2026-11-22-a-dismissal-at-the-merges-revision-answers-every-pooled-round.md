# A dismissal at the merge's revision answers every pooled round of its head

Amends: [the decision that a shared dismissal holds only at its own revision](2026-11-20-a-shared-dismissal-holds-only-at-its-own-revision.md), the gate's pooled reading and a repeated dismissal

Status: for [issue #395](https://github.com/melian-agent/melian/issues/395), on [pull request #638](https://github.com/melian-agent/melian/pull/638). The maintainer ruled on 2026-11-22, and the ruling is recorded on the pull request in [this comment](https://github.com/melian-agent/melian/pull/638#issuecomment-7074033927).

## Problem

The merge gate pools every counted round of one head, a stacked parent's included. Each round read a dismissal as the amended decision says: it holds only at the revision it was made at. So a round of another revision of the head read every dismissal of its copy of a finding as ended, and the finding stayed live whatever a maintainer dismissed.

Example: pull request B is stacked on A. A round of B's merge, M..H, raises P1 finding F, and so does A's round of the same head, A..H. The maintainer dismisses F at M..H. A's round reads the dismissal as ended, since it reviewed A..H, so the gate blocks on F. Dismissing again changes nothing, and before this decision the same dismissal made again wrote no new record, so even the merge's own round kept reading it as ended by any later round.

## Decision

The maintainer ruled:

> A dismissal made at the merge's own revision answers that finding in every pooled round of the same head, a stacked parent's round included, and a dismissal made again counts as made again even when the dismisser and the reason are the same. A new head still ends every dismissal.

So, at the gate:

- A dismissal made at the merge's revision holds in every pooled round of its head, whether that round was written before or after it. Only a round of another head ends it.
- A later round of the merge's revision leaves it standing unless its sighting of the finding carries a different trigger, which reopens it as before. A round of another revision of the head tests its own sighting the same way.
- A dismissal made at any other revision, a stacked parent's included, still ends at the merge's own round, so it clears nothing at the gate.
- A dismissal by someone the gate does not count, or a record the store did not get from a trusted writer, still counts for nothing.

A host's reading of its own single round is unchanged. `RecordedRound.of` takes the reading only when a caller names the revision it pools at, which the gate alone does.

A dismissal made again after a round writes a new record. Its frontier names the rounds since, and it supersedes the first. `ReviewRecords.made` returns the stored record only when that record's frontier is the new one, so a replay with nothing new since still writes nothing. A record found for a dismissal, as a review shares or names one, is still the one the store holds whatever its frontier, now the copy no other copy supersedes.

## What the gate prints

The gate prints the dismiss command for each dismissal a round ended or cannot judge, as it did before the previous pass. One case remains where no dismissal at this head helps: a round of another revision whose own sighting reopens a dismissal at the merge's revision, because its proving hunks are not the merge's. A dismissal here carries the merge's trigger, so none clears that round's copy. The gate lists each such finding in `held`, with the first round that holds it and its revision, and says only a push clears it.

## Tests

`record-gate.test.ts` holds the cases. A dismissal at the merge's revision clears the finding in a stacked parent's round written after it, and in one written before it. A round of another head ends it. A later round of the merge's revision that sights the finding unchanged keeps it. A dismissal whose record does not count clears nothing, and one made at the parent's revision still ends at the merge's round. A dismissal made again writes a second record that names the round since and supersedes the first, and one made again with no round since writes nothing. A parent's round whose proving hunk differs from the merge's holds the finding live, and the gate names it in `held`. `review-records.test.ts` checks `made` and `dismissal` on a repeated dismissal, and `gate.test.ts` the messages.
