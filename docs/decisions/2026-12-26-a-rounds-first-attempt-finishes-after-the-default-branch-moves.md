# PUBLISH-15. A round's first attempt finishes after the default branch moves; reruns do not

The workflow's jobs are `pending`, `round`, `report` and `record`. The first two refuse a run whose commit the default branch has moved past. `report` and `record` carry on only in a first attempt whose `round` job's `checked` output equals the run's commit. Any rerun on a commit the branch has moved past is refused. An attempt, default branch or head that cannot be read fails closed.

Why: A round on [PR #294](https://github.com/melian-agent/melian/pull/294) reviewed for 11 minutes and posted nothing because `main` moved.

Decided: maintainer 2026-11-08, first (cs), then in the builder's session after an attacking review

Serves: [promise 1, 17](../promises.md).
