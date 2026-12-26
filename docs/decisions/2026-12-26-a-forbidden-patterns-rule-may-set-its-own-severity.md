# CONFIG-5. A forbidden-patterns rule may set its own severity

The `forbidden-patterns` guardrail reports added lines that match a pattern. A rule in it may set its own `severity`, which overrides the guardrail's for that rule's findings. A line that several rules match gets the strictest. A rule with no severity behaves as before.

Why: Documentation rules belong at `P3` without lowering `focused-test` or `dynamic-import`.

Serves: [promise 3, 14](../promises.md).
