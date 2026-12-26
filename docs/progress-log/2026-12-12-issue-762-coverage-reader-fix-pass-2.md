# Issue #762: the coverage reader's second fix pass

Melian's second round on [pull request #785](https://github.com/melian-agent/melian/pull/785) found eight problems in the coverage reader. The coordinator answered how to handle each on 2026-12-12, in its own session. That answer is the coordinator's, not a maintainer's ruling. This pass fixes five of them, A to E. Each fix began with a test that failed on the head before it.

- 9fd87772b: a dismissal applies only when a standing sighting cites exactly the files it cites. Before, a dismissal of a narrower report also dismissed a wider one with the same ID, and could lift an injection's void. [The reader's rules](../decisions-archive/2026-12-12-coverage-reader-rules.md) already said "equal". 9fdf31da9 adds a test for the other side: a dismissal that cites more than the sighting.
- 96838c03a: a run its findings budget capped now covers nothing. The maintainer's ruling M5 counts a run its budget ended and names no cap. The two older decisions say a capped record covers nothing. Leaving the cap out fails closed, since the file is owed again. The coordinator chose this and will put it to the maintainer. The reader's rules decision now amends both older decisions, for budget-ended runs alone.
- 6d160cd58: a version 4 lens record with no delivery keeps its findings. It still has no read to cover from.
- 0368c5d89: `melian coverage` exits 2 for a range whose sides never shared history. Before, resolving the range threw first, and the command exited 1. The test builds a real orphan branch.
- b51950777: a test holds every record ID a row lists, for two partial records and for two covering reads.

The other three went to follow-up issues, each blocked by issue #762:

- [Issue #789](https://github.com/melian-agent/melian/issues/789): a renamed file's injected text does not void the runs shown it under its new name.
- [Issue #790](https://github.com/melian-agent/melian/issues/790): the reader keeps sightings an escalation dropped.
- [Issue #791](https://github.com/melian-agent/melian/issues/791): a file a lens read with its file tool, or met through search, is not in the list the reader voids on. It needs the maintainer, since M4 says "shown".

## Mutants

[The pass's inventory](2026-12-12-issue-762-coverage-reader-fix-pass-2-mutants.json) lists every mutant of 350657037...9fdf31da9 from `melian mutants list`. It claims each of the 47 generated mutants in `coverage-reader.ts` and `packages/cli/src/coverage.ts`. A scratch runner at b51950777 applied each mutant, found a failing test, and ran that one test alone, mutated and unmutated. It counted a kill only when exactly one test was collected and that test passed unmutated.

- 43 killed by a named test.
- 1 new test. Turning the first `every` in the exact match into `some` survived until 9fdf31da9's test. That test failed with the mutant and passed without it.
- 3 equivalent, with reasons in the inventory:
  - Only a done outcome has a `capped` field, so forcing the status check true leaves the run unfinished.
  - A read with no delivery never joins the counted reads, so its `shown` fallback is never consulted.
  - Forcing that read into the counted reads adds an empty `shown`, which no row ever matches.

The first gate on this pass failed once: a 5-second timeout in `packages/evals/test/triage.test.ts`, a file this pass does not touch, while the mutant runner loaded the machine. The gate was then rerun whole.
