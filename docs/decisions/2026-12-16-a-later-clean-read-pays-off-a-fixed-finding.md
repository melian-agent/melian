# A clean read pays off a fixed finding's file

Amends: [the reader's rules](2026-12-12-coverage-reader-rules.md), its rule that a lens owes a finding's file by its own sightings
Amends: [the variant decision](2026-12-16-a-sighting-belongs-to-one-lens-variant.md), its open question whether a fixed finding keeps its file owed at every later head
Amends: [the file-content decision](2026-12-07-delta-review-is-coverage-by-file-content.md), rule 5: a changed finding's own file stays owed to its lens even where rule 1 counts it covered, until a read pays it off as below

Status: the maintainer answered the three questions on this design "all as recommended" on 2026-12-16, in the coordinator's session, recorded by the coordinator [on issue #841](https://github.com/melian-agent/melian/issues/841#issuecomment-7759254352). The design is the builder's, in the second and third versions on that issue, as the second review changed it.

## Problem

A sighting falls once any path it cites changes, and the reader then has the lens owe the finding's file for `changedFinding`. Nothing ever paid that debt. A fix changes the cited file, so the sighting falls, and no later run can make it stand again: a run that finds nothing writes no sighting.

For example, `correctness` sights finding F on `a.ts`, citing `lib/x.ts`. The author fixes `lib/x.ts`. Every later round owes `a.ts` to `correctness`, though a full read after the fix found nothing.

## Rule

A covering read of the file, by the variant the fallen sighting belongs to, pays that sighting off when all four hold:

1. The read was shown whole, at its present entries and diff rows, every cited path whose cited entry differs from its entry now. It covers each such path as the reader counts a read of a file: under that path's own policy digest, level and model.
2. The read was shown no cited path at other entries than its present ones.
3. The read's record holds no sighting of the same finding ID.
4. The fallen sighting's finding is not an injection attempt. Every lens record of the changeset in the set, whether a round names it or not, is at payload version 4 or later, and none sights an injection that no dismissal lifts.

The fourth condition narrows the rule the maintainer approved. Builder agent: it came from the Actions round on [pull request #847](https://github.com/melian-agent/melian/pull/847) and its review of record. An author who rewrites the injected text leaves the lens nothing to sight, and the silent read that follows would otherwise pay the injection off. A rewording draws no finding of its own, so silence proves nothing there. Codex's review of the same head found that a read shown a cited path under a policy it no longer has still paid. So the first condition now asks the read to cover each such path. Both narrow the rule in the safe direction. The coordinator asked on 2026-12-18 that these be recorded here and is telling the maintainer.

The maintainer ruled on 2026-12-19, [on pull request #847](https://github.com/melian-agent/melian/pull/847#issuecomment-7861374083), that an injection blocks a payoff. Builder agent: the first form of this condition refused only a read shown a file an injection cites. The next two rounds found reads it let through. A lens record names only the files its read was shown. So a file the lens opened with `read_file` or `search` leaves no trace. Neither does an injected file renamed or copied to a new path. Each was a new instance of one class, an exposure list the reader does not have. So the condition now holds every payoff while any injection no dismissal lifts stands in the changeset, which needs no exposure list. A merged finding with an injection among its claims is already an injection attempt to the reader, which reads every claim, and the reader merges no hunks. The reader's own rule 7 still voids a read only at the entries an injection cites; this condition decides payoffs alone. The next round found one more: a lens record before payload version 4, which the reader drops before it reads its sightings.

## The maintainer's ruling on the injection class

The maintainer ruled on 2026-12-19, in the coordinator's session, "847 injection changeset", recorded by the coordinator [on pull request #847](https://github.com/melian-agent/melian/pull/847#issuecomment-7863626945). Condition 4 is that ruling, in the builder's words, which he accepted. Every route found so far tied the block to files or records an author controls, so the block now asks only what the whole set of lens records says.

- **Every lens record counts, named or not.** A record no complete round names counts for no read and no sighting, but an injection it sights still blocks every payoff, until a dismissal lifts it.
- **Version 4 or later, not the current version.** A lens record before payload version 4 states nothing it cites, so the reader cannot tell what it sighted. Any such record blocks every payoff in its changeset. A later payload version does not block, so a version bump does not end payoffs in every changeset reviewed before it. Each later version must therefore still state the cited entries of its sightings.

He was told three costs:

- **One unlifted injection holds back every payoff in the pull request** until a dismissal lifts it or the injection is fixed and dismissed.
- **A pull request whose rounds straddle version 4**, which shipped on 2026-12-13, gets no payoff at all. On `melian/state` on 2026-12-19, 2 of the 19 changesets holding version 4 lens records also held older ones.
- **No record rule can see an injection no lens reported.** A rewording that no lens sights leaves no record to block on, so a silent read after it pays a finding off. No rule closes this route.

The reader also counts only the records of the changeset it is asked about. Another changeset's records, such as a range review of the same code, are not counted, so an injection sighted only there blocks nothing here. That is a known limit.

A covering read is one the reader already counts for the file. So the read's own record must still be named by a round, its policy digest must match and its model must be accepted. Only a sighting of the same ID blocks a payoff. Another finding on the file is judged by its own sightings.

The rule stores no new fact and changes no payload. It reads the lens records' `delivery.shown` and the sightings' `cited`, which [issue #757](https://github.com/melian-agent/melian/issues/757) already writes.

## Costs the maintainer accepted

- **An author who changes a cited file without fixing it can lose a true finding to one silent read.** A full review can do the same on any push. Letting an open thread keep its file owed waits until change-request threads become records.
- **A debt is paid only when the lens reads the path.** A round can only name each fallen cited path to the lens and ask it to read the path with `read_diff`, which [issue #805](https://github.com/melian-agent/melian/issues/805) builds. A lens that reads its own file but not the cited one leaves the debt in place.
- **A defect reported under another rule, or on other lines, gets a new ID and does not block a payoff.** It stands as a candidate for the verifier.
- **A read made before the sighting can pay it off.** The reader checks no order between records. If the author puts a cited file back to content a read was shown whole before the finding, that read pays the sighting off. The maintainer accepted this on 2026-12-19, [on pull request #847](https://github.com/melian-agent/melian/pull/847#issuecomment-7861374083).
- **Some debts never end.** A cited file outside the change that a merge of `main` moves can never be shown to a lens, so its finding's file stays owed. So does a cited file put back to its base. Both review too much, never too little. [Issue #846](https://github.com/melian-agent/melian/issues/846) is the way to end that debt.
- **A changed cited file the lens may not read keeps the debt for good.** A lens can open any file with its tools, but the reader counts a read only of a file the lens covers. A lens covers no file outside its paths. For example, `correctness` with paths `src/**` sights a finding on `src/a.ts` that cites `config/limits.json`; once the author fixes `config/limits.json`, no `correctness` read can cover it, so `src/a.ts` stays owed. Nor does a lens cover a file where its band's floor is `skip`. For example, a `melian.yaml` sets the floor of `correctness` to `skip` under `docs/`; a finding on `src/a.ts` that cites `docs/limits.md` stays owed once that file changes. The maintainer accepted this debt on 2026-12-19, [on pull request #847](https://github.com/melian-agent/melian/pull/847#issuecomment-7861374083). Two tests in `coverage-reader.test.ts` pin both cases.

## Builder agent: one more debt, for the maintainer's reading

A cited file that is renamed and fixed is never paid off. The finding cites the old path, and a read of the renamed file covers only the new one. So the finding's file stays owed. It reviews too much, never too little. The contracts lens raised it as advisory on 2026-12-19, in the round on commit 31a9ae7.
