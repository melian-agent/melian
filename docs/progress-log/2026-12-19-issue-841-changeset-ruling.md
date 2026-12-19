# [Issue #841](https://github.com/melian-agent/melian/issues/841): the changeset-wide injection ruling

[Pull request #847](https://github.com/melian-agent/melian/pull/847), for [issue #841](https://github.com/melian-agent/melian/issues/841).

The maintainer ruled on 2026-12-19, in the coordinator's session, "847 injection changeset", which the coordinator recorded [on the pull request](https://github.com/melian-agent/melian/pull/847#issuecomment-7863626945). No payoff holds in a changeset unless every lens record of it in the set, whether a round names it or not, is at payload version 4 or later and none sights an injection that no dismissal lifts.

- **The reader.** `CountedRecords` now keeps the sightings of a version 4 lens record no complete round names, apart from the counted ones, and notes any lens record before version 4. `InjectionVoids.blocksPayoffs` holds when an older record exists, or when an unlifted injection stands in a named or an unnamed record. An unnamed record still counts for no read and no sighting, and rule 7 still voids only by named records.
- **Failing tests first.** Three cases failed at 438c5f25f, each with `a.ts correctness: covered`, and pass at 68046d0b3. `841 T21` puts an injection in an unnamed record. `841 T22` puts one in a version 3 record, and a second case shows a version 3 record that sights nothing blocks too. Two more cases keep a payoff: an unnamed record that sights nothing, and an unnamed injection a dismissal lifts.
- **Dead code.** None is left. The check tied to the files a paying read was shown went in 4be4e0dd0. `paidBy`'s refusal of an injection still decides a lifted injection, which T20 pins.
- **The decision** now states the rule, the three costs he was told, the route no rule closes, and that another changeset's records are not counted. The design and the identity guideline say the same.

Mutants of 68046d0b3, enumerated with `--claims-in packages/pipeline/src/coverage-reader.ts`, are in [the fifth inventory](2026-12-19-issue-841-fix-mutants-5.json). A scratch runner applied each and ran its named test alone, after that test passed unmutated, at 68046d0b3. All 35 were killed.

After both rounds on 703353535, two `841 T23` cases close the own-build round's test gap: a cited file whose base alone moves, as after a retarget. Unshown to the later read, it keeps `a.ts` owed; shown whole under its new pair, it pays off. The first fails when `paidBy` compares only the heads of a cited entry. The round's four writing advisories are fixed. The Actions round's finding that a budget-ended read pays off a finding is with the maintainer.
