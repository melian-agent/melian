# TOOLING-12. Telemetry records what providers report and stays out of every key

Telemetry is what a review records about its own model calls: tokens, cost, time and reasoning level.

- **Level.** For each request Melian records the level it asked for, the reasoning settings it saw in the request, and the level the provider reported, each apart. It keeps only the names of settings, in `melian.model-usage`.
- **Usage.** It sums what Pi reports, and never rebuilds or estimates it. Lost usage prints `usage incomplete: N request(s) not measured`.
- **Time.** Any stretch over a second that no stage covers is named `untimed`. A model time nobody knows is absent, not zero.

Telemetry never enters task inputs, keys, findings, verdicts or fingerprints.

Why: One requested level produced different settings at different providers.

Decided: not recorded, except that lost usage is marked incomplete: coordinator, [PR #146](https://github.com/melian-agent/melian/pull/146)

Serves: [promise 11](../promises.md).
