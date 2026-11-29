# Issue #626: a round exports only what adjudication decided from

The design lens, in a Melian round on 209a144a5 of [pull request #677](https://github.com/melian-agent/melian/pull/677), found that the export trusted a version it never compared. The adjudication commit measures the round's records from findings version V. The adjudication task runs later and reads the version again. When a second writer on the same store, such as `melian dismiss` or a second `melian review --rerun`, lands a findings write in between, adjudication decides from V+1. The export guard checked only that the decided version was still current, so it held, and the review exported the set measured from V: a round that stands for no verdict adjudication reached.

The fix has `startAdjudication` return the version it measured from, `measuredFrom`, and the export guard in `packages/pipeline/src/review.ts` also requires the decided version to equal it. On a mismatch the review exports nothing, as it already did for a replaced review. `packages/pipeline/src/code-hashes.ts` records the new hash of `review.ts`.

## The failing test first

The test `a review that names a record store and writes a walkthrough > writes no round when a findings write lands between the adjudication commit and adjudication's read`, in `packages/pipeline/test/review-records-export.test.ts`, wraps `findingsVersion` so that the adjudication task's read, the one that comes from a task's runtime rather than the review's harness, first commits a findings version bump. It asserts the write happened, the verdict holds the contracts finding, and no round is exported.

On d07c037a1, before the fix, it failed for the reported reason, at the last assertion:

```
× writes no round when a findings write lands between the adjudication commit and adjudication's read 415ms
AssertionError: expected [ { …(6) } ] to deeply equal []
Tests  1 failed | 55 skipped (56)
```

With the fix it passes: `Tests  1 passed | 55 skipped (56)`.

## Mutants

The enumerator, `node scripts/enumerate-mutants.mjs d07c037a1...b558aabd2`, lists 16 mutants in `review.ts`, all on the changed lines. A scratch script applied each one, ran its named test alone in `review-records-export.test.ts` by an anchored name, after that test passed unmutated with exactly one test collected, and restored the file. 14 were killed; `git status` was clean after the run.

| Line | Mutant | Named test | Result |
| --- | --- | --- | --- |
| 2251 | attach path's return object to `{}` | adds the same bytes when the same head is reviewed again | killed |
| 2262 | create path's return object to `{}` | writes no round when a findings write lands between ... | killed |
| 4164-4166 | whole guard to `true` | writes no round when a findings write lands between ... | killed |
| 4164-4166 | whole guard to `false` | exports nothing until adjudication decides ... | killed |
| 4164-4166 | last `&&` to `\|\|` | writes no round when a findings write lands between ... | killed |
| 4164-4165 | task and measured operands to `true` | writes no round when a findings write lands between ... | killed |
| 4164-4165 | first `&&` to `\|\|` | writes no round when a findings write lands between ... | killed |
| 4164 | task comparison to `true` | writes no round when another review decided the verdict again ... | killed |
| 4164 | task `===` to `!==` | exports nothing until adjudication decides ... | killed |
| 4164 | `decision?.task` to `decision.task` | exports nothing until adjudication decides ... | survived; equivalent |
| 4165 | measured comparison to `true` | writes no round when a findings write lands between ... | killed |
| 4165 | measured `===` to `!==` | exports nothing until adjudication decides ... | killed |
| 4166 | current comparison to `true` | writes no round when another review changed the findings ... | killed |
| 4166 | current `===` to `!==` | exports nothing until adjudication decides ... | killed |
| 4166 | `?? 0` to `&& 0` | exports nothing until adjudication decides ... | killed |
| 4166 | `findingsDecided?.versions` to `findingsDecided.versions` | exports nothing until adjudication decides ... | survived; equivalent |

The two survivors are optional chains this change only reflowed. Both are equivalent on this path. A completed adjudication writes its decision in the commit that ends it, and nothing deletes one, so `decision` is defined. The adjudication commit opened the findings document for the revision, so its snapshot is defined.
