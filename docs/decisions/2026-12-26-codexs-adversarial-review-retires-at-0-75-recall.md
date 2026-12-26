# EVAL-11. Codex's adversarial review retires at 0.75 recall of its own findings, and only by the maintainer's decision

Melian must find at least 0.75 of Codex's own distinct, valid, in-scope findings. Each finding counts once, and each pull request once across rounds. At least one such finding is needed, since "zero findings leave recall undefined".

**The window** is the ten most recent eligible merged pull requests after 2026-10-06T00:00:00Z. Early hand-written records stay outside it and are not filled in later. A missing Codex record or a pending judgement blocks. Missing comparisons are never rebuilt. Fewer than ten keeps Codex running.

**Meeting the bar retires nothing.** Work pauses, and the maintainer decides. "The retirement is a decision file of its own, not a side effect of a number." Only he may tighten the criterion (`docs/guidelines/evals.md`).

Why: A window of records alone could leave out a hard newer pull request.

Decided: maintainer 2026-10-06 (0.75, place not recorded), 2026-10-21 (early records), 2026-12-06 (cs) (Codex against its own findings; the window's terms stand, "716 rule as written")

State: partly built; nothing computes the result

Serves: [promise 18](../promises.md).
