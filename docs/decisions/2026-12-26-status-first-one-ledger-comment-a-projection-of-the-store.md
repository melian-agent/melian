# PUBLISH-3. Status first; one ledger comment, a projection of the store

**Order.** Melian posts the status, then the review and what closes old findings, then the ledger. The ledger is one comment that lists the pull request's rounds and findings. If publication is abandoned, the status becomes `error`. The review falls back to its body alone before Melian gives up.

**The status description.** `melian publish` never refuses one for its length. It is at most 140 UTF-16 units. `setStatus` applies `toWellFormed()`, cuts the prose and adds "…". It drops half a character left before the "…", and appends `; base <40 lowercase hex>` whole.

**The ledger comment.** Each pull request has one, owned by Melian and edited in place. It carries a signed marker and a hidden stamp with a version. Its ID is stored for the changeset. Melian takes over a comment it has no record of only when the author is proved: by the token's login, a recorded ledger, or Melian's own review on that pull request. "A signed body alone never authorises adopting a comment." The third proof is only as good as Melian's claim to that review, and [PUBLISH-6](2026-12-26-threads-the-open-set-comes-from-recorded-posts.md) names a gap in it. With no way to know the author, it makes a fresh ledger. A marker it cannot verify stops the publish. Melian then posts no duplicate and says how to recover.

The ledger is never a source of truth. `melian findings --json` is the interface. Melian never edits the pull request's description. Publishing never asks a model. The walkthrough is written in the review, and its failure never changes the exit code.

Why: A head must carry a status even when the ledger needs recovery. A refused status left an earlier `success` standing, which the merge group then copied ([pull request #168](https://github.com/melian-agent/melian/pull/168)). A cut inside an emoji sent half a character.

Decided: not recorded; the restatement is step 26's audit, and the description rule comes from the reviews on [pull request #168](https://github.com/melian-agent/melian/pull/168)

State: built (host only; Actions rounds post no ledger)

Serves: [promise 2, 9, 13](../promises.md).
