# STATIC-10. `melian mutants list` writes a version-2 inventory, and `sample` gives a reproducible spot check

`melian mutants list <range|#pr> [<file>...] [--claims-in <file>]... [--json] [--limit N|--all]` lists the mutants that the installed Stryker instrumenter makes on changed production lines. It shows 200 rows by default and reports what it left out. It runs no head code. It reads files through git and makes the mutants in an empty scratch directory.

A row's identity is the SHA-256 of `[file, line, column, endLine, endColumn, mutatorName, replacement]`. A test's is `{ file, path }`, never `fullName`. The builder adds `claim` (`killed`, `new-test`, `equivalent`, `suite`), `evidence` and `survivorClasses`, on generated rows only.

`sample` picks rows for a reviewer to rerun. It takes, in hash order, every new-test and equivalent claim, one row for each file, mutator and survivor class, and 20% of each file's remaining killed claims, rounded up. It refuses an incomplete inventory, missing evidence, or an unknown label or claim, and names it. It refuses an older inventory that holds `suite`. All output goes through `visibleText`.

Why: Hand-chosen mutants left 67 survivors over five pull requests.

Decided: maintainer 2026-10-24 (enumeration in any language, for customers too, and for the `tests` lens; place not recorded) and 2026-11-14 (cs) ([PR #409](https://github.com/melian-agent/melian/pull/409), claim values); format and sampling details builder

State: built. `scripts/enumerate-mutants.mjs --json` still writes the older unversioned format.

Serves: [promise 18, 19](../promises.md), through the `tests` lens.
