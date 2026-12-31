# Where a shared rule lives

[Issue #974](https://github.com/melian-agent/melian/issues/974) serves [promises 20 and 24](../promises.md). The [brief](../../AGENTS.md#briefs) now asks who decides a shared rule and which callers must agree. The [independent reviewer](../review-of-record.md#the-brief) finds a second caller without seeing the builder's findings. A spelling correction needs no extra report.

## One input, two writers

[The shared status change](https://github.com/melian-agent/melian/pull/944) removed status calculations from the workflow and its script. Its [progress entry](2026-12-26-issue-806-the-status-pools.md) recorded [local publication](https://github.com/melian-agent/melian/issues/941) as a remaining writer.

Apply the new question to that example. Keep the head fixed. The shared records hold a blocker and the local review is clean. Check every status write from both commands against a fake provider. Can either post success? A team that uses only local reviews needs a different answer. A team whose shared store is temporarily unreachable still uses shared reviews.

An import check cannot answer that question. A behavioural test can. This walkthrough leaves the publication fix to its own issue.

For a dependency boundary, the [Enola experiment](../spikes/enola-review-readers.md) shows which imports the proposed rules catch.

## What the coordinator checks

On [the architecture issue](https://github.com/melian-agent/melian/issues/973), the coordinator links the next three changes that use this guidance. For each, cite a duplicate avoided, a distinction kept for a concrete reason or a missed case. Correct any misleading instruction where agents use it and retire redundant advice.
