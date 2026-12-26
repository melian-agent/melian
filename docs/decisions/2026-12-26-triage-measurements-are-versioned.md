# EVAL-8. Triage measurements are versioned, complete and comparable only like for like

Triage is the cheap model that picks how hard each lens looks. `triageQuestionSet.version` is tied to a hash of every shipped lens's question in `questions.json` ([STORAGE-12](2026-12-26-triage-question-records-keep-their-reachable-history.md)). Six example changes measure how well a model answers them. They give the share of exact answers, the mean distance in levels, and how often it chose too shallow a level.

Two measurements compare only when the model, its thinking level and the golden set are the same. A level that was never set is not the same as "off". A failed run writes `complete: false` with the choices it has, before it throws. Comparing against it is `incomparable`. A file with no version reads as complete.

Why: A reworded question changed every decision without moving the version.

Decided: not recorded ([PR #146](https://github.com/melian-agent/melian/pull/146) and others)

Serves: [promise 18](../promises.md).
