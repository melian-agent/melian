# Five points left by the wait for planted text

Date: 2027-01-01. [Issue #1025](https://github.com/melian-agent/melian/issues/1025), after [pull request #988](https://github.com/melian-agent/melian/pull/988). The maintainer ruled on 1 January 2027 that these are fixed in the next pull request, [recorded there](https://github.com/melian-agent/melian/pull/988#issuecomment-8289489593).

- **Removed text was asked about again after an upgrade.** A review made a record for each old report before it read the store it names. The report then had two records, and the answer in the store named only one. The review now reads that store first.
- **`melian dismiss` took an answer no review reads.** On a machine that reviewed nothing, an ordinary finding could be dismissed without `--records`. It is refused, as it already was where a review exists.
- **`melian dismiss` left out a warning.** It now warns of a report whose record is lost before it says there is no verdict to decide again.
- **Two tests passed without the code they name.** One now asserts that no review starts while a record cannot be saved. Two more assert that this machine's store is written first.

Each of the first three has a test that failed first.

The proof is in [the inventory](2027-01-01-issue-1025-planted-text-leftovers-mutants.json): 15 mutants in `packages/cli/src/commands.ts`, each killed by a named test alone. Three changes that Stryker does not make were run by hand too, and each fails a test: no save before the review, no read of the named store first, and the two stores written in the other order.
