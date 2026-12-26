# STATIC-9. A claim is proved against its named test alone, by each pass, with no final rerun

Stryker is the tool that makes mutants and runs tests against them. No builder runs it, or `static.mutation`, before a round. Each pass of work proves its own commits' mutants (`<parent>...HEAD`), and that is the pull request's proof. A final rerun is waived for good.

A mutant runs against its named test alone. The test is named by its file plus `ancestorTitles` and `title`, joined with ` > ` in an anchored pattern, never Vitest's flat name. A run counts only if exactly one test was collected, and it passed without the mutant first.

Why: One pass's 30 mutants replayed in 52 seconds against a 1,037-mutant ledger.

Decided: maintainer 2026-11-04, 2026-11-07, 2026-11-09, 2026-11-10 (waiver), made permanent 2026-11-14; some places not recorded

Serves: none.
