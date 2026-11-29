# Issue 395: the merge gate decides from the shared records

Builder agent: [pull request #638](https://github.com/melian-agent/melian/pull/638) adds `melian gate "#N"`, piece (b) of build 4 of step 46. It decides whether a pull request's head may merge into its base tip now. It reads only the shared records on `melian/state`, and writes nothing.

`RecordGate.decide` in `packages/pipeline/src/record-gate.ts` counts every round at the head whose base the tip's history holds. It reads each round's findings under the tip's policy through `RecordedRound.findingsUnder`, whatever policy the round was decided under. Where rounds disagree on a finding, it keeps the strictest resolution, then the lower severity, then the first counted copy.

Coverage comes only from a round of exactly the merge base to the head. Its account must match its tier, and its read must stand as reviewed. A round that replaces another, or names a record of another revision, covers nothing. The gate is not reviewed when a record is missing, when git cannot place a round's base, or when a counted round's records refuse. A dismissal stands only when no counted round holds its finding live, and only for a finding the merge's diff touches.

The facts a round's account is judged on moved from `record-relay.ts` to `review-records.ts`, so the relay and the reader share one copy. The move changes no behaviour. The reader now names each shared dismissal it cannot judge.

## Mutants

The enumerator listed 504 mutants over `a3f6f070...4a7c2f08c`. 406 generated mutants sit in four of the five trust files, and every one carries a claim: 385 killed and 21 equivalent, each with its reason in the inventory, `2026-11-21-issue-395-merge-gate-mutants.json`.

`record-relay.ts` is left out of `claimsIn`. Its one change calls `roundFacts` in place of its own copy, and Stryker makes no mutant of that call. The moved code is proved where it now lives, in `review-records.ts`.

The runs came in passes, each against its named test alone, after that test passed unmutated with one test collected:

- `record-gate.ts` and `gate.ts` ran at 4b236dc5. Neither file has changed since, so those claims carry by mutant ID.
- `recorded-round.ts` changed when #575's head merged, so every one of its mutants ran again at 4a7c2f08c.
- `review-records.ts` ran at 4a7c2f08c.
- The survivors of `record-gate.ts` ran at 91c424094, against the tests that commit added, over the source at 4a7c2f08c.

The first form of the test for the ID tie-break used findings of one severity, and every line-230 mutant survived it. Each round's verdict already arrives sorted by path, severity, line and ID. The test now gives the P0 the middle ID, which the round lists first.

## A fork's head

Round 44870637568 found that the gate counted records for a fork's head, against rule 6 of the shared-record decision. The gate now asks `writerTrust`, as the relay does, and refuses a head that is not a writer's with exit 2. No signing key is pinned yet, so no record counts for such a head.

The new test failed first at c1558877a, with the gate exiting 0, and passes at 087bcb5ec. Its five mutants are in `2026-11-21-issue-395-merge-gate-fork-mutants.json`, over `c1558877a...087bcb5ec`. Each ran at 087bcb5ec against its named test alone, and all five were killed: four by the fork's test, and the one that refuses every head by the test of a writer's head that merges.

## The verifier and the floor

The review of record found two more ways the gate covered what the host would not.

- A round whose verifier did not run covered the merge. The host caps a finding its verifier never judged at advisory and reads the round as not reviewed, yet the gate passed it. Now such a round covers nothing and still hands over its findings; another round whose verifier ran covers. The test failed first at 9ec750f5d with `expected true to be false`, and passes at 9bffbd7ff. With a verifier no model could serve, the round reads not reviewed, its P1 still blocks, and it covers nothing.
- A lens that ran below the floor the base tip now sets still covered. The gate now takes each lens's level from the check in its standing record, which the round's host wrote, and covers the lens only at or above the floor for every path it covers. A run with no level meets none. The test failed first at 9bffbd7ff, covering `lens.contracts` from a careful run under a floor of deep, and passes at 7e3a6da85.

Their mutants are in `2026-11-21-issue-395-merge-gate-verifier-mutants.json`, over `9ec750f5d...9bffbd7ff`, and `2026-11-21-issue-395-merge-gate-floor-mutants.json`, over `9bffbd7ff...7e3a6da85`. Each ran at its own commit against its named test alone, after that test passed unmutated. Of 12 for the verifier, 11 were killed and 1 is equivalent. Of 28 for the floor, 27 were killed and 1 is equivalent. Each equivalent has its reason in the inventory.

## Pooled rounds, the merge's own round, and the gate's words

The maintainer agreed on 2026-11-22, in the coordinator's session, that the gate pools sound rounds, and that the merge's own round keeps every finding. [The decision](../decisions/2026-11-22-the-gate-pools-sound-rounds.md) records both, with the residual he accepted: a failure the head causes only sometimes passes on a clean rerun.

- The merge's own round now keeps every finding it raised, including a pre-existing one in a file the change leaves alone. A round of another revision, such as a stacked parent's, still contributes only findings in the merge's diff. The test that holds a pre-existing P1 at acknowledge in `src/u.ts` failed first at 908d0ae91 with `expected [ true, 'passed', [] ]`, and passes at 994c213a8. The test that drops a stacked parent's finding outside the diff passed before and after.
- The gate's output now names the level a lens ran at and the floor the base tip sets now, and says a new round at that floor is the remedy. A round whose verifier failed is named as such for each check it would have covered. `TierAccount.floor` gives the highest floor of a lens's variants. The tests failed first at 994c213a8, on the old wording and on `account.floor is not a function`, and pass at 5c9417068.

Their mutants are in `2026-11-22-issue-395-merge-gate-own-round-mutants.json`, over `908d0ae91...994c213a8`, and `2026-11-22-issue-395-merge-gate-messages-mutants.json`, over `994c213a8...5c9417068`. Each ran against its named test alone, after that test passed unmutated. All 11 of the merge's own round were killed. Of 49 for the words, 36 were killed at 5c9417068, 8 by the tests ff44e822a adds or changes, and 5 are equivalent, each with its reason in the inventory.

The run found the verifier test hollow: its second round raised no finding, so its account never named the verifier, and three mutants that refuse every round's verifier passed it. It now raises a finding its verifier refutes. The earlier verifier inventory's claims on those lines hold, since a test that does run a verifier killed them.

## Dismissals, the unjudged cap, and a round that covers nothing

Round 12's findings, and the coordinator's answers on approach of 2026-11-22, which it has told the maintainer, led to four changes. [The pooling decision](../decisions/2026-11-22-the-gate-pools-sound-rounds.md) records each.

- The gate asked again for a dismissal of a finding its verdict did not hold live, and named a dismissal twice when two rounds read it. It now lists an ended or unjudged dismissal only for a live finding, and each once. The tests failed first at 2357f8b66, four of them, the first with `expected [ Array(2) ] to deeply equal [ [ '351340b781727cb4' ], [] ]`, and pass at bced4d347.
- A round of the same head at another base, a stacked parent's included, ends a dismissal made on the merge's own round. The gate's message now names that round's revision. The CLI test failed first on the old wording and passes at ec2b9f518.
- A host caps a finding a failed verifier never judged at advisory, and reads the round as not reviewed. Pooling let a second clean round cover every check, so a P1 merged as advisory. The gate now reads such a finding uncapped, whatever the round's verifier check says. The test failed first at ec2b9f518 with `expected [ [ 'src/a.ts', 'advisory' ] ] to deeply equal [ [ 'src/a.ts', 'block' ] ]`, and passes at 6660045dc and 694c82292. 7474c8f44 proves that a host's own reading keeps the cap.
- A round that covers nothing lowers nothing at the gate: its findings count unjudged and uncapped, and it contributes no refutation, no lowering and no coverage. A round of another revision, such as a stacked parent's, counts as covering nothing. The test of a verifier that refuted one claim and then failed showed `expected [ [ 3, 'block' ] ] to deeply equal [ [ 1, 'block' ], [ 3, 'block' ] ]` at 7474c8f44, and its lowering pair failed with line 1 at acknowledge. Both pass at 530f1b44a, and the CLI's message for such a round says to push a fix or dismiss the finding.

The fake model cannot run a verifier outside its accepted route, since `review()` takes no plan, so a verifier that judged one claim and then failed stands in for it.

Their mutants are in `2026-11-22-issue-395-merge-gate-unjudged-mutants.json`, over `2357f8b66...694c82292`, and `2026-11-22-issue-395-merge-gate-covers-nothing-mutants.json`, over `7474c8f44...530f1b44a`. Each ran against its named test alone, after that test passed unmutated. Of 22 for the unjudged cap, 20 were killed at 694c82292 and 2 at 7474c8f44, one by the test that commit adds. Of 14 for a round that covers nothing, 11 were killed at 530f1b44a, 2 by the test the next commit adds, and 1 is equivalent, with its reason in the inventory.

## A sound round of another revision keeps its verifier's verdicts

The coordinator narrowed the rule on 2026-11-22, as an answer on approach that it told the maintainer: only a round that is not sound lowers nothing. A round is sound when the host would read it as reviewed, its verifier having run. A sound round of another revision, a stacked parent's included, still covers nothing, but a finding its verifier refuted stays refuted. Counting a sound parent's refutations as live would have blocked stacked pull requests on findings a verifier already threw out.

- The stacked parent's test is turned around. It failed first at cff85c2d9 with `expected [ [], [ [ 1, 'block' ] ], false ] to deeply equal [ [], [], true ]`, and passes at 00c82325d. Its pair holds that a parent round whose verifier did not finish still lowers nothing.
- The gate's message now says a sound round's verifier's verdicts stand, and that a round that is not sound lowers nothing, like a round whose verifier did not finish.
- A round of the merge's revision resolves to that revision, so e8814b286 reads every round's coverage under its own revision and drops the branch.

Their mutants are in `2026-11-22-issue-395-merge-gate-sound-parent-mutants.json`, over `cff85c2d9...e8814b286`, run at e8814b286. Each ran against its named test alone, after that test passed unmutated. Of 50, 47 were killed, 36 of them by the tests these commits add, and 3 are equivalent, each with its reason in the inventory.

## No dismiss command that cannot clear the finding

The coordinator asked on 2026-11-22, as an answer on approach, that the gate never print a dismiss command that cannot clear the finding. It has put the rule underneath to the maintainer: whether a dismissal at the merge's own revision should answer a finding in every pooled round of the same head. Nothing is built for that.

A round of another revision of the head reads every dismissal of its own copy of a finding as ended, whatever the order, so a finding such a round holds live stays live whatever is dismissed at this head. The gate now records, for each ended or unjudged dismissal, the first round of another revision that holds its finding live. Where one does, the message names that round and its revision and says only a push, which starts a new head, clears it, in place of the command. A round that is not sound, of another revision, says the same.

Writing the test that the command still works found a second trap. The same dismissal made again, by the same dismisser for the same reason, records nothing new, so its record keeps the old frontier and the later round still ends it. The command now says to give a reason other than the earlier one. One test holds that the same reason leaves the finding live, and another that a new reason clears it.

- The tests failed first at 74cf1117e: the gate named no round holding the finding (`expected [ [ '8f3f919a7c886b44', undefined ] ] to deeply equal [ [ '8f3f919a7c886b44', { …(2) } ] ]`), and both CLI messages printed the old command. All pass at 6bdc989a8. The test that a new reason clears the finding passes at both heads, since the gate's reading of that case did not change.
- The decision said a stacked parent's round ends a dismissal made on the merge's own round "when it is written later". That is true only of the merge's own round's reading. The parent's round ends the dismissal of its own copy whatever the order. The decision now says both.

Their mutants are in `2026-11-22-issue-395-merge-gate-held-mutants.json`, over `74cf1117e...6bdc989a8`, run at 6bdc989a8. Each ran against its named test alone, after that test passed unmutated. Of 32, 30 were killed and 2 are equivalent, each with its reason in the inventory. 28 fell to tests this pass adds or changes. One of them, the remedy for a round that is not sound at the merge's own revision, survived the first run; 8e195cd2d adds its case to the CLI test, and it fails there. Of the 2 killed by older tests, one, in the verdict of a set that cannot decide, was run by hand against the test that fails such a set.


## A dismissal at the merge's revision answers every pooled round

The maintainer ruled on 2026-11-22, in [this comment](https://github.com/melian-agent/melian/pull/638#issuecomment-7074033927), that a dismissal made at the merge's own revision answers its finding in every pooled round of the same head, and that a dismissal made again counts as made again. [The amending decision](../decisions/2026-11-22-a-dismissal-at-the-merges-revision-answers-every-pooled-round.md) records it. The coordinator asked for the attacking cases as unit tests before the code, and confirmed on 2026-11-22 that only a new head ends such a dismissal, a stacked parent's round written after it included.

The cases, and what each must be:

- A dismissal at the merge's revision clears the finding in a parent's round of the same head, written after it or before it. Both failed at 00a8610a1 and pass now.
- It does not clear the finding once a round of another head is written. That held at 00a8610a1 and still does.
- A dismissal at a parent's revision clears nothing at the gate. "names a dismissal once, though two counted rounds read it as ended by the same round" holds that, unchanged.
- A dismissal whose record does not count clears nothing. That held and still does.
- A dismissal made again after a round writes a new record whose frontier names the round, and supersedes the first. It failed at 00a8610a1, where `ReviewRecords.made` returned the stored record whatever its frontier. One made again with no round since still writes nothing.
- A later round of the merge's revision that sights the finding unchanged keeps the dismissal. That held at 00a8610a1 and still does.
- A parent's round whose proving hunk differs from the merge's holds the finding live against the dismissal. The gate lists it in `held` and prints no dismiss command there. That failed at 00a8610a1, which had no such list.

The red run at 00a8610a1 had nine failures across `record-gate.test.ts`, `recorded-round.test.ts` and `gate.test.ts`, each for the reason its case names, and one more in `review-records.test.ts`. All pass at f58e67cd3.

`RecordedRound.of` reads the pooled rule only when the gate names the revision it pools at, so a host's reading of its own round is unchanged. `ReviewRecords.dismissal` and `dismissalIdentity` still find the stored record whatever its frontier, now the copy no other copy supersedes. The earlier test that `made` returned the stored record after a round kept its title and its `dismissal` assertion; its `made` assertion moved to a new test of the ruled behaviour.

The first mutant pass over f58e67cd3 left survivors that showed two gaps, which 93c635563 closes:

- The gate kept only the first round that held each finding live, so a second parent round that held it went unnamed. `held` now lists every such round. The test failed first with `expected [ [ '18ecdcf16fbdb5d2', …(1) ] ] to deeply equal [ [ '18ecdcf16fbdb5d2', …(1) ], …(1) ]`.
- A dismissal made again over a stored record of it that names no frontier, which no reader applies, returned that record. It now writes a new record that supersedes it. The test failed first with `expected [ undefined, [] ] to deeply equal [ [], …(1) ]`.

Both pass at 93c635563, 87 of 87 in their files. 4b5e7de87 makes the test that a parent round's other finding reopens nothing report that finding at P1: a round keeps no P3, so the finding never reached the round's sightings, and a gate that tested the dismissal against every sighting still passed it.

Their mutants are in `2026-11-22-issue-395-merge-gate-pooled-mutants.json`, over `00a8610a1...4b5e7de87`, run at 93c635563, and the three that name the test 4b5e7de87 changes rerun at 4b5e7de87. Each ran against its named test alone, after that test passed unmutated. Of 86, 76 were killed, 61 of them by tests these commits add, and 10 are equivalent, each with its reason in the inventory. Six of the equivalents rest on one fact: a round at the dismissal's own revision sees the hunks it was made against, so its sightings always hold it.
