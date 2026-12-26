# Issue #762: the coverage reader

[Issue #762](https://github.com/melian-agent/melian/issues/762) builds the reader that [the records decision](../decisions-archive/2026-12-11-delta-review-computed-from-records.md) calls for. `CoverageReader`, in `packages/pipeline/src/coverage-reader.ts`, takes a record set and each file's present state. From those alone it says which files each lens has covered and which it owes, and why. It also says which findings stand and which verification and dismissal records judge them. `melian coverage --records dir:<path>` prints the answer as text or JSON. With no store, every file is owed. No round, verdict or status reads the answer yet. The coverage document, `CoverageWriter` and `Coverage.owed` stay until [issue #777](https://github.com/melian-agent/melian/issues/777) removes them.

The review's stamp and the reader now take a file's policy digest from one place: the review's own lens selection, `ChangeLenses`. Before, `FilePolicies` chose the lenses for each file itself. A nearer `melian.yaml` that turned a lens off, or a file outside every lens's paths, could then give the stamp and a reader different digests. The move changes the producers' code hashes, so the first review after this lands reuses no stored run.

The maintainer ruled on the plan's two open points on 2026-12-12, in the coordinator's session, as [the coordinator recorded](https://github.com/melian-agent/melian/issues/762#issuecomment-7648402732):

- A run that met an injection covers nothing, for good, until a dismissal with equal `cited` lifts it.
- A run that ran out of budget still counts what it read whole, and the answer says how many covered reads came from such runs.

The tests cover each of the plan's nine rules, and the ten cases the plan's review raised. Each case also gets every arrival order up to 24, plus a split across two directory stores. Two tests use real git: one changes only a file's mode, and the other sits beside an unchanged file whose name git gives by bytes. A rebuild test runs a review with `--records`, deletes the Pi store and asks again from a fresh clone. The answer is byte for byte the same.

The plan's rule 3 said a check with no lineage owes the file `model`. But a review records lineage only for a lens that left its committed route, so no file a normal review read would ever be covered. The reader now takes the model from the run's outcome when the check has no lineage, and still asks the digest whether the route accepts it. A review whose base commits no route, as the rebuild test's does, still owes `model`, since no route accepts anything.

A fix pass on [pull request #785](https://github.com/melian-agent/melian/pull/785) followed its review. Each fix began with a test that failed on the head before it. [The coverage reader's rules](../decisions-archive/2026-12-12-coverage-reader-rules.md) records the rules these fixes set:

- e4ebde4b9 voids every read of a run that was shown an injected file. Only a dismissal the judgements apply can lift the void.
- 272214e31 decides per lens whether a finding still stands. A lens whose own sighting fell owes the file, even while another lens's sighting stands. This is the coordinator's tightening, not a ruling.
- 356fffe46 applies a verification only when it covered the whole defect: every standing finding ID and source, and every entry the sightings cite.
- 348d3d490 tells one merge base, several and none apart. With no merge base, the answer has no rows and `melian coverage` exits 2.
- 0397fffdb keeps the criss-cross merge-base test stable whatever second the merges ran.
- e3d206b25, 9249e56bd and 61c5a7ddf kill the mutants the review found surviving:
  - they assert whole answers, and prove which records the reader collects paths from;
  - they hold which entries an injection voids;
  - they port the floor test for a checked-out and a detached head.
- 1484c4bc4 restores the records decision. The reader's rules move into a decision that amends it.

The inventory, [2026-12-12-issue-762-coverage-reader-mutants.json](2026-12-12-issue-762-coverage-reader-mutants.json), lists every mutant of the range from `melian mutants list origin/main...HEAD --json --all` at d41cc5188. It claims each of the 510 generated mutants in the four trust files that have any: `coverage-reader.ts`, `policy-digest.ts`, `file-coverage.ts` and `packages/cli/src/coverage.ts`. `review.ts` changes one property value, from which Stryker makes no mutant, so it is not named there; ba734a031 changed the tests in `verification.test.ts` and `file-coverage.test.ts` that hold it.

A scratch runner applied each mutant at d41cc5188, found a failing test in its candidate files, and ran that one test alone, mutated and unmutated, counting a kill only when exactly one test was collected and it passed unmutated. The counts:

- 501 killed by a named test. One of them, the `TreePairs.from` block at `file-coverage.ts` line 115, is killed in `coverage-reader.test.ts`, which the first pass of the runner did not try.
- 1 new test: the CLI's revision branch at line 34 forced false, killed by "reads a pull request's policy from its base branch's tip, not from the diff's merge base" in `packages/cli/test/coverage.test.ts`. The test stands a spy on `ReviewSource.ofStored` in for a stored pull request. It failed with the mutant and passed without it.
- 8 equivalent, each with its reason in the inventory:
  - In `same`, every caller passes a present entry, since the reader asks only for owed keys and cited paths it read.
  - Only lens and verification records carry payload version 4, and the branch above takes every lens record.
  - Covering reads are finished, so their outcome is done and their check present: both line-401 mutants.
  - At line 521, an outcome that is not done has no model; the `??` to `&&` swap does not parse.
  - At line 522, `accepts` already refuses an undefined model.
  - `store.close()` only sets a flag.

The CLI's `"."`, `""` and `"full"` mutants the earlier pass judged equivalent are string literals, which the configuration excludes.
