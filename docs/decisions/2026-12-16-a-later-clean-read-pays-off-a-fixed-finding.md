# A later clean read pays off a fixed finding's file

Amends: [the reader's rules](2026-12-12-coverage-reader-rules.md), its rule that a lens owes a finding's file by its own sightings
Amends: [the variant decision](2026-12-16-a-sighting-belongs-to-one-lens-variant.md), its open question whether a fixed finding keeps its file owed at every later head

Status: the maintainer answered the three questions on this design "all as recommended" on 2026-12-16, in the coordinator's session, recorded by the coordinator [on issue #841](https://github.com/melian-agent/melian/issues/841#issuecomment-7759254352). The design is the builder's, in the second and third versions on that issue, as the second review changed it.

## Problem

A sighting falls once any path it cites changes, and the reader then has the lens owe the finding's file for `changedFinding`. Nothing ever paid that debt. A fix changes the cited file, so the sighting falls, and no later run can make it stand again: a run that finds nothing writes no sighting.

For example, `correctness` sights finding F on `a.ts`, citing `lib/x.ts`. The author fixes `lib/x.ts`. Every later round owes `a.ts` to `correctness`, though a full read after the fix found nothing.

## Rule

A covering read of the file, by the variant the fallen sighting belongs to, pays that sighting off when all four hold:

1. The read was shown whole, at its present entries and diff rows, every cited path whose cited entry differs from its entry now, and covers each such path as the reader counts a read of a file: under that path's own policy digest, level and model.
2. The read was shown no cited path at other entries than its present ones.
3. The read's record holds no sighting of the same finding ID.

4. The fallen sighting's finding is not an injection attempt.

The fourth condition narrows the rule the maintainer approved. Builder agent: it came from the Actions round on [pull request #847](https://github.com/melian-agent/melian/pull/847) and its review of record. An author who rewrites the injected text leaves the lens nothing to sight, and the silent read that follows would otherwise pay the injection off. A rewording draws no finding of its own, so silence proves nothing there. Codex's review of the same head found that a read shown a cited path under a policy it no longer has still paid, so the first condition now asks the read to cover each such path. Both narrow the rule in the safe direction. The coordinator asked on 2026-12-18 that these be recorded here and is telling the maintainer.

A covering read is one the reader already counts for the file. So the read's own record must still be named by a round, its policy digest must match and its model must be accepted. Only a sighting of the same ID blocks a payoff. Another finding on the file is judged by its own sightings.

The rule stores no new fact and changes no payload. It reads the lens records' `delivery.shown` and the sightings' `cited`, which [issue #757](https://github.com/melian-agent/melian/issues/757) already writes.

## Costs the maintainer accepted

- **An author who changes a cited file without fixing it can lose a true finding to one silent read.** A full review can do the same on any push. Letting an open thread keep its file owed waits until change-request threads become records.
- **A debt is paid only when the lens reads the path.** A round can only name each fallen cited path to the lens and ask it to read the path with `read_diff`, which [issue #805](https://github.com/melian-agent/melian/issues/805) builds. A lens that reads its own file but not the cited one leaves the debt in place.
- **A defect reported under another rule, or on other lines, gets a new ID and does not block a payoff.** It stands as a candidate for the verifier.
- **Some debts never end.** A cited file outside the change that a merge of `main` moves can never be shown to a lens, so its finding's file stays owed. So does a cited file put back to its base. Both review too much, never too little. [Issue #846](https://github.com/melian-agent/melian/issues/846) is the way to end that debt.
