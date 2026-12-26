# CONFIG-16. Lenses are not shown mutation inventories

This is about Melian's own repository only. A mutation inventory is a JSON file in which a builder lists which test catches each small deliberate break. Each lens in the root `melian.yaml` has `"!docs/progress-log/*.json"` in `paths`. So a pull request that changes only an inventory runs no lens ("skipped: no paths", an allowed skip). "No lens reviews a builder's claims in an inventory". Only the review of record's `--sample` checks them.

Why: Inventories were 9,256 of [pull request #532](https://github.com/melian-agent/melian/pull/532)'s 11,500 lines, and burnt lens budgets until the round read not reviewed.

Decided: maintainer, 2026-11-18 (cs)

Serves: none.
