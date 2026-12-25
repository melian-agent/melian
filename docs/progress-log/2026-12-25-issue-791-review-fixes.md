# What the first reviews of the planted-text rule found

Two Melian rounds and the review of record read [pull request #917](https://github.com/melian-agent/melian/pull/917) at `98bb7c597`. Codex's review was waived for first reviews that start before 26 December 2026, 21:58 UTC.

| Commit | What it answers | Red, then green |
| --- | --- | --- |
| `0decd6c30` | Two people dismissed one report at once, one as a false alarm and one as real. The false alarm won. Every dismissal that applies must now say false alarm. | `expected 'a.ts trust-boundary: covered' to be 'a.ts trust-boundary: injection'`, then 330 passed. |
| `ec49bb352` | The answer named a dismiss command that cannot reach a report from before a push, or one in a `git:` store. It now says so. It also said every file was owed for a head with no merge base, which owes nothing. | The render test failed on the old text, then 330 passed. |

The first of those limits stays, and [the decision](../decisions/2026-12-25-an-unanswered-report-of-planted-text-stops-every-review.md) names it. [Issue #925](https://github.com/melian-agent/melian/issues/925) builds the command that ends it.

One gap in the tests closed and passed at once: a report in the answer to a fix check, in a record with no revision, stays unanswered.

The fixes have 14 mutants, in `2026-12-25-issue-791-review-fixes-mutants.json` over `98bb7c597...ec49bb352`. Each ran by hand at `ec49bb352` against one named test alone, which passed unmutated first, and each was killed.
