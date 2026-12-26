# Pull request #670: a run that stopped short never stands for reuse

The maintainer ruled on 2026-11-30, in the coordinator's session, that a lens run a budget stopped counts for its own review but never stands for a later one. The ruling is recorded on [pull request #670](https://github.com/melian-agent/melian/pull/670#issuecomment-7263124895). Before it, `runStands` in `packages/pipeline/src/review.ts` reused any run whose record read `ran`, so a run a budget had cut short was copied into the next review in place of a whole run.

- `runStands` now refuses a record with `budgetEnded` or `capped`. That covers the row of [the decision's table](../decisions-archive/2026-11-29-a-budget-end-counts-with-a-note.md#when-an-open-attack-counts) for an attack the prober's own budget stopped it reaching, since that budget's end always sets the record's `budgetEnded`. The table's last cell now reads "no".
- The decision, the pipeline guideline's section on lens reuse, and the identity guideline's row for the lens request key say the same.

## Tests first

`packages/pipeline/test/run-stands.test.ts` replaced its three "lets a run stand" cases for a capped or budget-ended run, and the probing case for an unreached attack, with one table, "never lets a run stand %s". All four cases failed on `0d93be8e5`, each expecting `false` and getting `true`, and passed after the fix. The pipeline, CLI and evals suites then passed whole: 6,403 tests.

## Mutants

`melian mutants list 0d93be8e5...HEAD --claims-in packages/pipeline/src/review.ts` at `26ceb55c8` listed 18 mutants that owe claims. The inventory is [2026-11-30-pr-670-stopped-short-runs-never-stand-mutants.json](2026-11-30-pr-670-stopped-short-runs-never-stand-mutants.json). A scratch runner applied each one and ran its named test alone, which passed on the unmutated head first. 16 were killed by tests in `run-stands.test.ts`. Two are equivalent: they fill `lensRecord`'s `given` and `handedBy` arguments, which shape only the record's notes and reason, and `runStands` reads only its status, `budgetEnded` and `capped`.
