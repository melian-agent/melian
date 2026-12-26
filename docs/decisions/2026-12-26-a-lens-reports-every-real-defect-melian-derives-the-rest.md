# LENS-2. A lens reports every real defect; Melian derives the rest

A lens supplies a location, a rule from its declared list, a severity, an explanation and evidence. Melian derives the snippet and everything else from the head. So a finding's identity never depends on a model's wording.

A lens learns what the change promises, attacks each promise, and reports every real defect it meets. It reports each under its own rule, or else under `melian/other-defect`, the catch-all, stored as `melian/other-defect:<lens>`. It also reports a suspicion it could not trace, and names the step it could not trace.

The `- P<n>:` lines in a lens's file define its severities, and the common scale defines the rest. Suppose a lens's lowest severity is P1 or P2, and it may not report `nit`. Then it reports a lesser defect at that lowest severity, for the verifier to lower. A lens whose lowest is P0 does not.

Why: On five pull requests Melian found 35% of 24 defects against the review of record's 42%; the rewrite reached 50%.

Decided: maintainer 2026-11-28 ([issue #655](https://github.com/melian-agent/melian/issues/655), "655 looks good, go ahead"), 2026-11-29 (catch-all naming; merging below the 0.8 precision bar) and 2026-12-04 (levels; lowest severity, option A; [PR #659](https://github.com/melian-agent/melian/pull/659)), all (cs); the 2026-10-03 derivation rule not recorded

Serves: [promise 18](../promises.md).
