# STATIC-14. A shared suite's duplicate assertions are claimed `suite` and judged by the reviewer

This applies only to a test suite kept under a source folder for other packages to import, whose port is trust or durability code. An assertion that is a case's only check of a promise is proved like any mutant.

Two kinds of mutant are claimed `suite`, never `equivalent`: one that deletes an assertion a neighbour in the same case also catches, and one that changes how a fixture is set up or cleaned. Each is listed by line under "suite assertion, proved per case", with a reason that names the proved neighbour by line.

The review of record checks each such row. The file is such a suite. The mutant does only that. The neighbour is in the same case, is proved, and checks the same promise. A row that fails is P2 and owes an ordinary proof.

Why: [PR #399](https://github.com/melian-agent/melian/pull/399) had 46 suite mutants, and 30 would have needed contrived broken stores.

Decided: maintainer 2026-11-14 (cs), [PR #399](https://github.com/melian-agent/melian/pull/399); that the reviewer judges the file coordinator 2026-11-14, [issue #406](https://github.com/melian-agent/melian/issues/406) (ratified)

Serves: none.
