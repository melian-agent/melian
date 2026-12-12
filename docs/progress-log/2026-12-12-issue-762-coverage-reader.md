# Issue #762: the coverage reader

[Issue #762](https://github.com/melian-agent/melian/issues/762) builds the reader that [the records decision](../decisions/2026-12-11-delta-review-computed-from-records.md) calls for. `CoverageReader`, in `packages/pipeline/src/coverage-reader.ts`, takes a record set and each file's present state. From those alone it says which files each lens has covered and which it owes, and why. It also says which findings stand and which verification and dismissal records judge them. `melian coverage --records dir:<path>` prints the answer as text or JSON. With no store, every file is owed. No round, verdict or status reads the answer yet. The coverage document, `CoverageWriter` and `Coverage.owed` stay until [issue #777](https://github.com/melian-agent/melian/issues/777) removes them.

The review's stamp and the reader now take a file's policy digest from one place: the review's own lens selection, `ChangeLenses`. Before, `FilePolicies` chose the lenses for each file itself. A nearer `melian.yaml` that turned a lens off, or a file outside every lens's paths, could then give the stamp and a reader different digests. The move changes the producers' code hashes, so the first review after this lands reuses no stored run.

The maintainer ruled on the plan's two open points on 2026-12-12, in the coordinator's session, as [the coordinator recorded](https://github.com/melian-agent/melian/issues/762#issuecomment-7648402732):

- A run that met an injection covers nothing, for good, until a dismissal with equal `cited` lifts it.
- A run that ran out of budget still counts what it read whole, and the answer says how many covered reads came from such runs.

The tests cover each of the plan's nine rules, and the ten cases the plan's review raised. Each case also gets every arrival order up to 24, plus a split across two directory stores. Two tests use real git: one changes only a file's mode, and the other sits beside an unchanged file whose name git gives by bytes. A rebuild test runs a review with `--records`, deletes the Pi store and asks again from a fresh clone. The answer is byte for byte the same.

The plan's rule 3 said a check with no lineage owes the file `model`. But a review records lineage only for a lens that left its committed route, so no file a normal review read would ever be covered. The reader now takes the model from the run's outcome when the check has no lineage, and still asks the digest whether the route accepts it. A review whose base commits no route, as the rebuild test's does, still owes `model`, since no route accepts anything.
