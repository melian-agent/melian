# Issue 942: a dismissal may land while a review runs

For [issue #942](https://github.com/melian-agent/melian/issues/942), stacked on [pull request #944](https://github.com/melian-agent/melian/pull/944). [The decision](../decisions/2026-12-26-a-dismissal-may-land-under-a-running-review.md) holds the rule and why.

- **Built:** `melian records relay` keeps a review whose run a dismissal landed under. It sets aside each dismissal whose whole content passes its check, then holds the rest to `sameRecords`, which is unchanged. `GitRecordStore.add` hands its caller the records at the tip, not their IDs.
- **Unchanged:** a review started from a plan, or resumed after a crash.
- **No stored shape and no key changes.**

The rule was attacked before it was built, with [38 tests on a prototype](https://github.com/melian-agent/melian/issues/942#issuecomment-8089507037). The prototype read only a record's kind and version, so an invalid dismissal passed. The code checks the whole content.

The test of the issue's own example failed on the old rule first: `expected [ 1, 3, …(1) ] to deeply equal [ +0, 6, '' ]`.

## Mutants

[The inventory](2026-12-26-issue-942-dismissal-lands-mutants.json) covers `c1b5ff5d6...d3f21f6e7`: 28 mutants, 27 killed and 1 equivalent. Each kill ran alone against its named test, and all 7 named tests pass unmutated. A first run showed that nothing refused a record of another kind at version 3, such as an old lens run. A test now does.
