A file in a folder whose own `melian.yaml` sets a lens's level now counts as read once the lens has read it at that level, for [issue #962](https://github.com/melian-agent/melian/issues/962). [The decision](../decisions/2026-12-27-a-file-is-read-under-its-own-folders-level.md) says why it never did before.

`FilePolicies.stamp` is gone. A review records each file's own `FilePolicies.digest`, which the reader compares with the digest it works out itself.

`packages/pipeline/test/folder-levels.test.ts` runs whole reviews over such a folder, on a fake model. Its cases were chosen to break the rule before the fix was written. On `main` at `0882ba416`, 14 of the first 16 failed, and each file that should have been covered was owed for `digest`. Three of those had faults of their own in how they set the change up, which I corrected. Two more cases came later: an owed file that a second review then covers, and one folder that asks for more than another's highest level. All pass now.

One older test, "states no policy for a file whose nearer melian.yaml gives the lens another band than the run's", held the old rule. It now holds the opposite. A test that compared the two digests went with the comparison.

## The mutation proof

[The inventory](2026-12-27-issue-962-folder-levels-mutants.json) lists 7 mutants over `0882ba416...582efabf3`. Two are recorded hashes. The other five, in `policy-digest.ts` and `review.ts`, are each killed by one named test, run alone at `582efabf3`: it passed without the mutant and failed with it.
