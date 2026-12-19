# Issue #828: each variant key against its nearest neighbour

The own-build round on [pull request #837](https://github.com/melian-agent/melian/pull/837) at e4cb2966f raised finding 9694c4b69ae8338d. No test failed if the `changedFinding` lookup took the fallen record's version in place of the lens's own. It was the second round to find an untested key in the reader. So this pass swapped every key and comparison option D changed for its nearest neighbour.

That made 16 swaps in `packages/pipeline/src/coverage-reader.ts`. Two of them survived every test, and each now has a new one:

- The lookup by the fallen record's version. An edited lens's earlier fallen sighting owes nothing while its present version's sighting stands.
- Telling the owning variant by digest in place of version. Two variants that both lack a digest are told apart by version.

Each swap was then run against one named test alone. All 16 tests collected one test, passed on the unmutated code, and failed with the swap. The pull request's table names each test.
