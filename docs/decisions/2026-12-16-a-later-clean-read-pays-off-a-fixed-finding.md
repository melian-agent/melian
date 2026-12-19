# A revert pays off a fixed finding's file

Amends: [the reader's rules](2026-12-12-coverage-reader-rules.md), its rule that a lens owes a finding's file by its own sightings
Amends: [the variant decision](2026-12-16-a-sighting-belongs-to-one-lens-variant.md), its open question whether a fixed finding keeps its file owed at every later head
Amends: [the file-content decision](2026-12-07-delta-review-is-coverage-by-file-content.md), rule 5: a changed finding's own file stays owed to its lens even where rule 1 counts it covered, until a revert pays it off as below

Status: the maintainer answered the three questions on this design "all as recommended" on 2026-12-16, in the coordinator's session, recorded by the coordinator [on issue #841](https://github.com/melian-agent/melian/issues/841#issuecomment-7759254352). The design is the builder's, in the second and third versions on that issue, as the second review changed it.

## Problem

A sighting falls once any path it cites changes, and the reader then has the lens owe the finding's file for `changedFinding`. Nothing ever paid that debt. A fix changes the cited file, so the sighting falls, and no later run can make it stand again: a run that finds nothing writes no sighting.

For example, `correctness` sights finding F on `a.ts`, citing `lib/x.ts`. The author fixes `lib/x.ts`. Every later round owes `a.ts` to `correctness`, though a full read after the fix found nothing.

## Rule

The maintainer narrowed this rule on 2026-12-20, [on pull request #847](https://github.com/melian-agent/melian/pull/847#issuecomment-7872286882), "847 narrow to revert". A later clean read no longer pays anything off. A fallen sighting is paid off only by a revert, when both hold:

1. Every cited path whose entry differs from the sighting's `cited` entry is back at the base the sighting saw: its base entry now and its head entry now both equal the sighting's cited base entry. A cited path whose present entries the reader was not given is no revert. A merge of `main` that moves a cited path's base is no revert either. A cited path the change added has no base entry, so it has no base to go back to. Deleting it, or renaming it so the path is absent, is no revert, since a rename keeps the code in the change under another name. At least one of those changed paths is a cause of the finding. The maintainer ruled on 2026-12-20, in the coordinator's session, "847 cause paths only", recorded by the coordinator [on pull request #847](https://github.com/melian-agent/melian/pull/847). A path counts as a cause unless every evidence location naming it, in the finding and in each claim merged into it, has the role `context`. The finding's own file has no role and counts as a cause, as does a path cited as a cause anywhere. So a revert of only what the finding cites as context pays nothing off.
2. The fallen sighting's finding is not an injection attempt. Every lens record of the changeset in the set, whether a round names it or not, is at payload version 4 or later, and none sights an injection that no dismissal lifts.

A revert needs no read: the code the finding was about is gone from the change, so the finding's file owes nothing for it. The file is covered or owed as rule 1 of the file-content decision says, by the reads of it that stand.

## Why silence no longer pays

Builder agent: a silent read proves nothing about a defect no lens names. The rounds on [pull request #847](https://github.com/melian-agent/melian/pull/847) found route after route by which a read that said nothing paid off a true finding: a reworded injection, a policy the read was shown under that no longer held, an injected file renamed or read by tool. Each closed one route and left the class open. A revert asks no lens anything. It reads the cited entries the sighting stored and the entries now, both of which the reader already has. The explicit check, a lens told which fallen findings to look for again and asked to say each is fixed, is [issue #855](https://github.com/melian-agent/melian/issues/855), blocked by [issue #805](https://github.com/melian-agent/melian/issues/805).

## Earlier forms of the rule

The maintainer first approved a payoff by a covering read, on 2026-12-16 as the status above says. That read was of the file by the sighting's variant, shown whole every changed cited path at its present entries, and held no sighting of the same ID. The Actions round and the review of record on [pull request #847](https://github.com/melian-agent/melian/pull/847) narrowed it twice: the read had to cover each path under that path's own policy, and an injection attempt was never paid off. The maintainer ruled on 2026-12-19, [on pull request #847](https://github.com/melian-agent/melian/pull/847#issuecomment-7861374083), that an injection blocks a payoff. The ruling of 2026-12-20 removed the read from the rule and kept the injection condition, which is condition 2 above.

## The maintainer's ruling on the injection class

The maintainer ruled on 2026-12-19, in the coordinator's session, "847 injection changeset", recorded by the coordinator [on pull request #847](https://github.com/melian-agent/melian/pull/847#issuecomment-7863626945). Condition 2 is that ruling, in the builder's words, which he accepted. Every route found so far tied the block to files or records an author controls, so the block now asks only what the whole set of lens records says.

- **Every lens record counts, named or not.** A record no complete round names counts for no read and no sighting, but an injection it sights still blocks every payoff, until a dismissal lifts it.
- **Version 4 or later, not the current version.** A lens record before payload version 4 states nothing it cites, so the reader cannot tell what it sighted. Any such record blocks every payoff in its changeset. A later payload version does not block, so a version bump does not end payoffs in every changeset reviewed before it. Each later version must therefore still state the cited entries of its sightings.

He was told three costs:

- **One unlifted injection holds back every payoff in the pull request** until a dismissal lifts it or the injection is fixed and dismissed.
- **A pull request whose rounds straddle version 4**, which shipped on 2026-12-13, gets no payoff at all. On `melian/state` on 2026-12-19, 2 of the 19 changesets holding version 4 lens records also held older ones.
- **No record rule can see an injection no lens reported.** A rewording that no lens sights leaves no record to block on, so a silent read after it pays a finding off. No rule closes this route.

The reader also counts only the records of the changeset it is asked about. Another changeset's records, such as a range review of the same code, are not counted, so an injection sighted only there blocks nothing here. That is a known limit.

The rule stores no new fact and changes no payload. It reads the sightings' `cited`, which [issue #757](https://github.com/melian-agent/melian/issues/757) already writes, and the cited paths' entries now.

## Costs the maintainer accepted

- **A fixed finding keeps its file owed.** Once an author fixes a cited file, the finding's file stays owed to the sighting's variant at every later head, until the author reverts the cited paths or [issue #855](https://github.com/melian-agent/melian/issues/855) gives a lens a way to say the finding is fixed. That reviews too much, never too little.
- **A revert pays off the sighting whatever any lens read since.** The code the finding was about has left the change, so nothing remains to owe. A defect reported under another rule, or on other lines, gets a new ID and is judged by its own sightings.
- **A merge of `main` is no revert.** A cited path whose base moved is not back at the base the sighting saw, so its finding's file stays owed. [Issue #846](https://github.com/melian-agent/melian/issues/846) is the way to end that debt.
- **No record rule can see an injection no lens reported.** A revert asks no lens, so this matters less than it did, but an injected change put back to its base leaves nothing to block on, and that is right: the injected text is gone.
- **A cited file that is renamed and fixed is never paid off.** The finding cites the old path, which is absent at the head now, so it is not back at its base.
- **Reverting only a context file pays nothing off.** Context explains a finding; it is not where the defect lives. A finding on `a.ts` that cites `lib/x.ts` as context stays owed when the author puts back `lib/x.ts` and leaves `a.ts` as it was. A changed context path must still be back for a cause's revert to pay off, so a cause put back beside a context path still changed keeps the file owed too.
- **Deleting a file the change added pays nothing off.** It would put the path back at its base, but a rename looks the same at that path, and a rename keeps the code. So a lens reads the finding's file again.
