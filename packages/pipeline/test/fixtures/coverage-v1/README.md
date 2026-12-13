# Recorded version-1 coverage

`state.json` holds the `melian.coverage` document, version 1, that the build of [pull request #742](https://github.com/melian-agent/melian/pull/742) wrote for one round with a verdict. The round reviewed a change to `a.ts`, both lenses read it at `quick` on `fake/medium`, and one `lens.correctness` finding on `a.ts` was recorded with its cited pairs. This is recorded output, not a hand-built shape.

No build writes or reads the document any more: the coverage reader answers from the shared records. `test/coverage-v1-reopen.test.ts` writes this document into an SQLite store, rebinding `changeset`, since a changeset ID names the temporary repository. It then reviews the change on that store and checks that the review completes and leaves the document as written.
