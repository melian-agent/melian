# LENS-10. The design lens judges against the decisions active at the base

`design` checks a change against the repository's decision log and design document. It is a heavy lens with one level, `careful`, `reads: functions` and `verify: true`. It reads the diff, the decision files the change touches and the matching sections of the design.

It loads every decision at the comparison base, and works out `Supersedes` and `Amends` by a fixed rule. A missing target, a cycle or an incomplete read refuses the review. One decision file holds at most 256 KiB.

Only decisions active at the base are a baseline. A head's edit to a decision is a change to judge. A deleted or renamed one is read at its base path. "a head decision that documents a weakening cannot excuse it". A new decision in the head that conflicts with an active one in the base, and does not link to it, is reported as `criterion-selection-bias`.

Why: Reading at the head let the author write the standard that excused them. On [PR #102](https://github.com/melian-agent/melian/pull/102) the verifier accepted the head's own superseding decision.

Decided: not recorded; the lens's tier was kept "as the maintainer instructed", date and place not recorded

Serves: [promise 15, 16](../promises.md).
