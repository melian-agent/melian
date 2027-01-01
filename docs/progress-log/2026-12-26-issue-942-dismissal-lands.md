# Issue 942: a dismissal may land while a review runs

For [issue #942](https://github.com/melian-agent/melian/issues/942). [The decision](../decisions/2026-12-26-a-dismissal-may-land-under-a-running-review.md) holds the rule and why.

- **Built:** `melian records relay` keeps a review whose run a dismissal landed under. It sets aside each dismissal whose whole content passes its check, then holds the rest to `sameRecords`, which is unchanged. `GitRecordStore.add` hands its caller the records at the tip, not their IDs.
- **Unchanged:** a review started from a plan, or resumed after a crash.
- **No stored shape and no key changes.**

The rule was attacked before it was built, with [38 tests on a prototype](https://github.com/melian-agent/melian/issues/942#issuecomment-8089507037). The prototype read only a record's kind and version, so an invalid dismissal passed. The code checks the whole content.

The test of the issue's own example failed on the old rule first: `expected [ 1, 3, …(1) ] to deeply equal [ +0, 6, '' ]`.

## The first reviews

Four read `2e107e098`, and none found a way to break the rule. They found parts of it that no test held, and one reason that was too broad.

- **Tests added:** a dismissal that the review started from, one that lands while a push is lost to it, and one of version 2. So are a broken one that lands as the records are added, and a skip that only a later dismissal would back.
- **Eight mistakes were put into the code by hand,** each one a reviewer had named, and each fails its test.
- **The reason:** a dismissal that takes back a false alarm about planted text does undo earlier reviews. The records land, and no reader counts them.

**The next review** passed, and named two more gaps in the tests. Every kind of dismissal is now tried, and one that is right in shape and wrong in content. Five more mistakes put in by hand each fail a test.

## Mutants

[The inventory](2026-12-26-issue-942-dismissal-lands-mutants.json) covers `34e69d461...6cfa10907`: 29 mutants. 27 are killed, each run alone against its named test at that head, and every named test passes unmutated. One is equivalent, and one is ignored by the configuration.
