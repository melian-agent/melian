# Issues 905 and 930: the fixes from the full round

For [issue #905](https://github.com/melian-agent/melian/issues/905) and [issue #930](https://github.com/melian-agent/melian/issues/930). Two full Melian rounds read [pull request #926](https://github.com/melian-agent/melian/pull/926) at a72eaf50f, one on `main`'s build and one on its own. Neither found anything that blocks. Both found the first point below.

- **With no row, nothing carried the stop.** Where no lens owes any changed file a read, the answer has no rows, so a missing record owed nothing and the answer read as clean. `CoverageAnswer.stopped` now says why no review counts, and `covered` and the stored-round reader ask it. It does the same for an unanswered report of planted text, which had the same gap from [pull request #917](https://github.com/melian-agent/melian/pull/917).
- **A telemetry record names its round by its key.** `recordsNamed` now returns it. No payload field holds it, so the test that walks the schemas could not have found it.
- **That test skipped five older schemas**, which the module did not export. The payload checks and the test now both read `payloadSchemas`, so the checks can use no schema the test does not see.

Five tests failed first, two each for the missing record and the planted text and one for telemetry, and pass now.

`recordsNamed` stays a free function beside `lensFindings`, though `SharedRecord` is a class. The payload types it reads live in a module that imports `SharedRecord`, so a method would make the two import each other.

## Mutation proof

The changed lines of `coverage-reader.ts`, `recorded-round.ts` and `record-payloads.ts` own 37 mutants. A named test, run alone after passing unmutated, kills each. [The inventory](2026-12-25-issue-905-full-round-fixes-mutants.json) lists them over `a72eaf50f...baeedc1f3`.
