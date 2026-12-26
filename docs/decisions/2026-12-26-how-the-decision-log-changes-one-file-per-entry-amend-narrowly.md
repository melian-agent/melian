# PROCESS-5. How the decision log changes: one file per entry, amend narrowly, supersede whole

AGENTS.md, Lessons live here, states the rules for authors: one file for each entry, when to use `Amends:` and `Supersedes:`, and the one exception for compaction. [LENS-11](2026-12-26-a-long-decision-index-warns-the-maintainer-may-compact-the-log.md) has the conditions on compaction.

What Melian checks: each new or changed `Supersedes:` draws one P3 `guardrail/supersession-drop` notice on the file that declares it. Only the first sentence of a declaration line supplies targets.

Why: Parallel pull requests must not conflict, and "GitHub ignores git merge drivers such as `union`". Replacements that said "only for X" silently lost clauses on [PR #116](https://github.com/melian-agent/melian/pull/116) and [PR #117](https://github.com/melian-agent/melian/pull/117).

Decided: one file for each entry not recorded; compaction maintainer 2026-11-14 (cs); amend and supersede maintainer 2026-10-18, after the attacking review on [PR #150](https://github.com/melian-agent/melian/pull/150)

Serves: [promise 1, 21](../promises.md).
