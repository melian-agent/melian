Two Melian rounds and the review of record read [pull request #907](https://github.com/melian-agent/melian/pull/907) at `7d811bb6e`. Codex's review of that head is still owed, since its login is at its usage limit. These commits answer the other three. Each red run was made against the source before its fix.

| Commit | What it answers | Red, then green |
| --- | --- | --- |
| `46fdabfdd` | A caller could pass one answer's hash and another's earlier reports. The reports now travel inside `owed`, under its one hash and basis. | A refactor: the caller passes one answer, not two, and 106 tests passed. |
| `49aab9448` | The reader could not see the lens settings of a file outside the change. | A refactor that hands the reader the lenses themselves; 410 tests passed. |
| `5d41855a9` | A quick run stopped by its level's ceiling was not read as advice. Advice was read from the changed files alone, never the report's own file. Advice left a debt when a cited file changed, which the coordinator decided on 2026-12-25 it should not, by [the decision](../decisions/2026-12-25-advice-leaves-no-debt.md). | 3 failed and 243 passed, then 246 passed. |
| `e94e57779` | The verdict on an earlier quick report was lost when this round's quick run made it again and the deeper run settled it. A verdict on several reports rested on one report's files. A record of another changeset was taken. Storing or clearing a carried verdict did not move the findings version. The verifier was told a cited file was unchanged, which nothing had checked. | 7 failed and 95 passed, then 102 passed. |
| `7499aef01` | The verifier's words changed, so three pinned requests did. | 3 failed, then 21 passed. |
| `911983f42` | Nothing held the answer's hash in the verifier's request when no lens runs. | A gap in the tests: it passed at once, and fails with the hash removed. |

Three tests closed gaps and passed at once: a lowering applies only from the strictest severity, an injection attempt is never lowered, and no dismissal this host alone holds is shown beside an earlier report. The last fails when its guard is removed. No red run was made for the finder an unfinished run names, the refusal of another changeset's record, or the refusal's error class; the mutants below hold the first two.

[The inventory](2026-12-25-issue-901-review-fixes-mutants.json) covers these commits alone: 144 mutants in the files that guard trust or durability, 142 killed and 2 equivalent, each with a reason. `lens-tools.ts`, `policy-digest.ts` and the pipeline's `verification.ts` changed too, and hold no mutant of these commits. Each ran by hand against one named test that passed unmutated first, at `e94e57779`, and the ones a wider choice of test or a new test settled at `911983f42`. The source is the same at both.
