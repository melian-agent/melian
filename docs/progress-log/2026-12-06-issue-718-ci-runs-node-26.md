# Issue #718: CI runs Node 26 alone

[Issue #718](https://github.com/melian-agent/melian/issues/718) moves Melian's CI to one Node line, by the maintainer's ruling of 2026-12-06, which [the decision](../decisions/2026-12-06-ci-runs-node-26-alone.md) records.

- `check.yml`'s matrix runs Node 26 alone, so the Linux job is `check (26)`. The probe-containment proof and the Vitest report upload, which ran only on Node 24, run on every check job. The step that installed npm 11 on Node 22 is gone.
- The macOS jobs run Node 26 and are named `test (macos, 26)` and `check (macos, 26)`.
- `melian-round.yml`'s four `setup-node` pins and `melian-review-group.yml`'s one move from 24 to 26.
- `AGENTS.md`, `melian.yaml`'s comment and `scripts/compare-platform-reports.mjs` name the new jobs and the one Node line.
- `scripts/melian-round-workflow.test.mjs` and `packages/core/test/merge-group-workflow.test.ts` pin Node 26, and the containment test asserts the matrix holds Node 26 alone. All three changed tests failed against the old workflows first.

`docs/design-implementation-plan.md`'s step 10 note keeps the job names the ruleset required when that step landed, and says the ruleset requires `check (26)` alone once this lands.

The issue's check, as the coordinator narrowed it on 2026-12-06, finds nothing: `git grep -nE "macos, 24|check \((22|24)\)|node-version: 24|matrix\.node == 2[24]"` outside the eval goldens, the verifier corpus, the recorded fixtures under `scripts/fixtures`, the dated records under `docs/` and the plan. The coordinator chose that narrowing, not the maintainer.
