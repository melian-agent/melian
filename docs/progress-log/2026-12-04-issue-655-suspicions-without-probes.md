# A probing level that runs without probes asks for suspicions

[Issue #655](https://github.com/melian-agent/melian/issues/655), [pull request #659](https://github.com/melian-agent/melian/pull/659). The round at `1120cc47f` ([run 46329908236](https://github.com/melian-agent/melian/actions/runs/46329908236)) found that a verified level that probes, run without probes because the host or the plan refuses them, lost the "Report a suspicion too" sentence. `#policy` in `packages/core/src/lens.ts` read the declared level, whose `probe` was set, though no planner or prober ran and a verifier judged the lens's findings.

`Lens.renderInstructions` now takes `probes`, and `reviewChangeset` passes false when `withoutProbes` gave a reason, so the policy renders as the level would without `probe`. The prober's `renderPolicy` is unchanged.

The test in `packages/pipeline/test/probing-level.test.ts`, "asks a verified level that runs without probes to report suspicions, as a level with no probe does", failed before the fix, with the reviewer's system prompt lacking `Report a suspicion too:`, and passed after it. The change is prompt wording and guards neither trust nor durability, so it owes no mutation inventory.
