# CONFIG-3. The root melian.yaml may tighten the review of itself, never loosen it

A change to the root `melian.yaml` is judged under the root's own configuration, with the defaults as a floor. The guardrail stays on. `severity` and `analyserSeverity` are each the stricter of the root's value and the default, so at least `P2` and `P1`. On a working-tree review, `melian.local.yaml` merges first and the floor applies after it.

A `policy-change-review` finding on any `melian.yaml` resolves under the configuration that judged it, never the file's own. It never resolves below `acknowledge`.

Why: A root that set `guardrails.policy-change-review.enabled: false` hid every later edit to itself.

Serves: [promise 15](../promises.md).
