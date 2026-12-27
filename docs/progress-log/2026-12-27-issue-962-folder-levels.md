A file in a folder whose own `melian.yaml` sets a lens's level now counts as read once the lens has read it at that level, for [issue #962](https://github.com/melian-agent/melian/issues/962). [The decision](../decisions/2026-12-27-a-file-is-read-under-its-own-folders-level.md) says why it never did before.

`FilePolicies.stamp` is gone. A review records each file's own `FilePolicies.digest`, which the reader compares with the digest it works out itself.

`packages/pipeline/test/folder-levels.test.ts` runs whole reviews over such a folder, on a fake model. Its cases were chosen to break the rule before the fix was written. On `main` at `0882ba416`, 14 of the first 16 failed, and each file that should have been covered was owed for `digest`. Three of the 14 had faults of their own in how they set the change up, which I corrected. One more case came before the first commit: one folder that asks for more than another's highest level.

One older test, "states no policy for a file whose nearer melian.yaml gives the lens another band than the run's", held the old rule. It now holds the opposite. A test that compared the two digests went with the comparison.

## The first reviews

All three read `413d61bb6`. Codex and the `trust-boundary` lens of the `melian round` workflow found the same problem: a run above a folder's highest level recorded nothing of the models it ran on, so the file stayed covered after they changed. The review of record found nothing to fix, and saw that this entry's count of cases was wrong.

`7b186acdf` fixes it with `PolicyDigest.under`. Two tests failed first for the reported reason: a file stayed covered once `main` swapped the models of the level it was read at, and a run by a variant edited since gave its debt to another folder's variant too. The second is the reader's other comparison of the same hash, which no reviewer named.

The review of the fixes, `413d61bb6...248218785`, found that no test held a run at `careful` above a `quick` limit to its models. The same test in `policy-digest.test.ts` now does. It fails when only `deep` is held so, which is the break the review described.

## The mutation proof

[The inventory](2026-12-27-issue-962-folder-levels-mutants.json) covers `policy-digest.ts`, `coverage-reader.ts` and `review.ts` over `0882ba416...7b186acdf`: 50 mutants, each killed by one named test, run alone. Each test passed without the mutant and failed with it. The runs were at `7b186acdf`. Two mutants survived every test at first. Both gave a lens that never probes another hash, which would have owed every file again once. "keeps the hash main recorded for a lens that never probes, since another would owe every file again" now kills both. It pins a hash that `main`'s own code gave.
