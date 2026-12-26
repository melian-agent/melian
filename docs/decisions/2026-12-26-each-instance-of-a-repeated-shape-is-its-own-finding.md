# LENS-3. Each instance of a repeated shape is its own finding

A shape is repeated when it occurs more than once in the change, or cannot be closed case by case. A lens reports each instance as its own finding, never folded into one. Each says it belongs to a class and how many instances were found. It cites the others as `context` locations, up to 10. When the shape is a list of banned inputs, the failure scenario lists every input that slips past.

Why: Rounds found one instance a round ([PR #116](https://github.com/melian-agent/melian/pull/116), [PR #117](https://github.com/melian-agent/melian/pull/117)), and folding broke the identity of dismissals and verdicts ([PR #121](https://github.com/melian-agent/melian/pull/121)).

State: built (lens instructions)

Serves: [promise 2, 18](../promises.md).
