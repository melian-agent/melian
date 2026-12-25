# A missing record stops every fix check

Amends: [a fix and its doubt share one finding key](2026-12-24-a-fix-and-its-doubt-share-one-finding-key.md), "What this gives up", its paragraph on a doubt whose own record is lost

Choice: while any round or verification of a changeset names a record the store does not hold, no fix check closes a finding or ends a debt in that changeset. The coordinator agreed this design on 2026-12-25, [recorded on issue #905](https://github.com/melian-agent/melian/issues/905). It is the coordinator's choice, not a ruling.

## Problem

A lens says an earlier finding is fixed, and a verifier confirms it. Another verifier doubts the fix, so the finding stays open. The doubt is a stored record, and a record can go missing. `CoverageReader` then saw the confirmation, did not see the doubt, and closed the finding. That happened in two ways:

1. The doubt's own record is gone. The round that wrote it still names it.
2. The lens reported the finding in two rounds, and the doubt names the second report. That round has lost some other record, such as a check's. A round that misses a record counts for nothing, so its report goes too. The confirmation of the first report closed the finding.

## The rule

The reader collects every ID each round of the changeset names, in all five of its lists: the records it read, its walkthrough, the rounds it replaces, the rounds it follows and the earlier records it relied on. It also collects every ID each verification names in its claims: the reports they judge, the runs whose probes the verifier was shown, the run whose check they judge, and the doubts they answer. An ID the changeset's records do not hold is missing. While one is, no fix check counts.

- **Any kind of record blocks, not only a lens or verification record.** The second way above starts from a record of any kind. A missing record's content is unknown anyway, so nobody can say which finding it was about. That is also why the rule covers the whole changeset.
- **A missing round blocks.** Its doubt may be lost with it. `roundsSince` in `recorded-round.ts` already treats a dismissal's evidence as unknown when a round it follows is missing.
- **A verification counts as well as a round.** A doubt can be lost together with the round that wrote it. No round then names it, but a later confirmation that answers it does. The report a doubt is about can be lost with its round in the same way, and the doubt names it.
- **Every field that names a record counts, not a chosen few.** Two reviews in a row each found one more name the rule had left out.
- **It is derived each time and never stored**, so it lifts when the record comes back.
- **`melian coverage` names each missing record and the record that names it**, in text and in JSON under `missing`, and says what to do. The plan does not hold them, so its version does not change.
- **A record that cannot be read still refuses the whole answer**, as before.

## When a record is gone for good

No new way out is built. Three things end the debt without a fix check: undoing the change to the file, the lens reporting the finding again, and the maintainer's dismissal of that report, which [issue #889](https://github.com/melian-agent/melian/issues/889) builds. Until it does, only the first two exist.

## What this gives up

- A round or a doubt that no round or verification names cannot be detected when it is lost.
- The rule covers fix checks alone. A lost record can still hide a finding, or the judgement that confirmed it, and leave its file `covered`. The reader did that before this rule. [Issue #930](https://github.com/melian-agent/melian/issues/930) holds it.
- A dismissal lists the rounds its writer held, and the reader ignores that list. The writer may have used another store, so a gap there can be normal.
- One lost record stops every fix check of its changeset, for findings it had nothing to do with. On 2026-12-25 `melian/state` held 353 rounds in 104 changesets, and none named a missing record. No round there named an earlier round or a record it relied on, so those two lists have no real data behind them yet.
