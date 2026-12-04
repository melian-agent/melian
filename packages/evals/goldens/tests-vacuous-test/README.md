# tests-vacuous-test

Seeded from finding 3 of the [comparison record](../../comparisons/2026-10-03-pr-12.md) for [pull request #12](https://github.com/melian-agent/melian/pull/12): the drop-above-accept test passed on the schema error instead of the check it was named for. `tests-clean-covered` is its clean counterpart.

As first written, no test held a band whose drop equals its accept, so the check's `>` could become `>=` unnoticed. A live lens rightly reported it, so [issue #666](https://github.com/melian-agent/melian/issues/666) adds the test `tests-clean-covered` has, after the vacuous one so its lines stay put. The twins now differ only in the vacuous test.
