# STATIC-16. `static.mutation` is an opt-in audit: test selection asks Vitest, and only a cold run approves

The check runs Stryker on Vitest over the production TypeScript lines the head added or edited. It is off Melian's tiers. A reviewer opts in with `tiers: { full: [static.mutation] }` in an uncommitted `melian.local.yaml`.

- **Findings.** A mutant that no test caught, or that no test covers, is a P2 `mutation/untested-behaviour`. A mutant the head's own comment switched off is a P2 too, `mutation/ignored-mutant`. So is a run past its timeout, `mutation/unmutated`, which also leaves the review not reviewed. Lines past the budget, and code that runs as a module loads, are not judged, and one P3 notice counts them.
- **Test selection.** Melian asks Vitest which tests relate to each mutated file, and passes them all as `testFiles`. The run repeats with the whole suite when that answer is empty, failed or unreadable, or when the first run errors or reports NoCoverage. Only the whole suite may report an uncovered mutant.
- **Policy.** Head code runs by [TRUST-8](2026-12-26-static-checks-run-unconfined.md). A change to `stryker.config.json`, a Vitest config, a setup file or `scripts/stryker-test-names.*` raises `policy-change-review`. Melian judges ignored mutants from the report's own settings, never from `statusReason`, which the head's comment can write.
- **Budget and skips.** `maxLines` is shared across files by largest remainder. It is 2,000 by default and 1,250 for Melian. Only the typed `noProductionLines` skip gets leave.
- **Reuse.** A run handed an earlier head's report is `provisional`: not reviewed, exit 2, status `error`. Only a cold run approves, one with `--cold` or with nothing to reuse. Reuse needs the same leave to run head code, and an earlier judged head that is an ancestor.

Why: Reading Vitest's configuration by hand failed in four rounds of [PR #98](https://github.com/melian-agent/melian/pull/98).

Decided: maintainer, dates and places not recorded: "Once we found the mutation gaps for a changeset, we should only run it again on the following changes", "Reuse while iterating, final run cold", and to ask Vitest; rest builder, [PR #98](https://github.com/melian-agent/melian/pull/98) and [PR #125](https://github.com/melian-agent/melian/pull/125)

Serves: [promise 13](../promises.md).
