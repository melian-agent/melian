# Recorded version-1 coverage

`state.json` holds the `melian.coverage` document, version 1, that this build's `CoverageWriter` wrote for one round with a verdict, recorded by `test/file-coverage.test.ts` run with `MELIAN_RECORD_COVERAGE_FIXTURE=1`. The round reviewed a change to `a.ts` under the test's `melian.yaml`, both lenses staged it at `quick` on `fake/medium`, and one `lens.correctness` finding on `a.ts` was promoted with its cited pairs. This is recorded output, not a hand-built shape.

The test rebinds `changeset`, since a changeset ID names the temporary repository, and reads the rest as written after an SQLite reopen. A later version of the document keeps this file and adds a reopen test from it.
