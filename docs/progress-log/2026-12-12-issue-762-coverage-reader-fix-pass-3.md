# Issue #762: the coverage reader's third fix pass

Melian's third round on [pull request #785](https://github.com/melian-agent/melian/pull/785) found three things in the reader the coordinator asked this pass to fix, on 2026-12-12 in its own session. That answer is the coordinator's, not a maintainer's ruling. It is the last fix pass before the maintainer reads the pull request. Each fix began with a test that failed on the head before it.

- 5ee8cbae9: a verification applies only when a round of its revision names it, as a lens record counts only then. Before, any verification record in the set judged its findings. The tests now name each verification in a round, as the exporter does.
- 87daa651b: a round that names a record the set lacks names nothing, so its lens records cover nothing and its files are owed again. The coordinator reads this as the fail-closed reading of the records decision's rule that such a round is not reviewed, and will take it to the maintainer. [The reader's rules](../decisions-archive/2026-12-12-coverage-reader-rules.md) record it as the coordinator's reading.
- e96a5ab98: three tests the round said were missing. `melian coverage` fails on a record store it cannot list, rather than reading it as empty. Every covering read that stopped short is counted, not one per file. A run that found no merge base owes its file.
- 52d83fa9f: two tests for mutants that survived the fixes, below.

The coordinator folded the round's rename finding into [issue #789](https://github.com/melian-agent/melian/issues/789), and filed the merged-defect verification finding as [issue #792](https://github.com/melian-agent/melian/issues/792), which needs the maintainer.

## Mutants

[The pass's inventory](2026-12-12-issue-762-coverage-reader-fix-pass-3-mutants.json) lists every mutant of d47ca26df...52d83fa9f from `melian mutants list`, and claims each of the 22 generated mutants in `coverage-reader.ts`. A scratch runner applied each mutant, found a failing test, and ran that one test alone, mutated and unmutated. It counted a kill only when exactly one test was collected and that test passed unmutated. The first run, at e96a5ab98, left three survivors; the second, at 52d83fa9f, left one.

- 19 killed by a named test.
- 2 new tests, both in the verification filter. Forcing its kind and version checks true survived until a test's round named an account record, and forcing its version check true survived until a round named a version 3 verification.
- 1 equivalent: forcing the kind check alone true. A round names only lens, verification and account records. Lens records take the branch before, and an account is version 1 or 2, so only a verification reaches the check with version 4.

The fix commits' three tests each killed the mutant the round named: reading a failed store list as empty, counting one stopped-short read per file, and owing merge bases only past one.
