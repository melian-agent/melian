# A carried catch-all finding lists the rule the escalated run may use

[Issue #655](https://github.com/melian-agent/melian/issues/655), [pull request #659](https://github.com/melian-agent/melian/pull/659). The round at `12bcaf5f3` ([run 46249695369](https://github.com/melian-agent/melian/actions/runs/46249695369)) found that a quick run's catch-all finding reached the escalated run as `melian/other-defect:correctness`. That run is told to confirm or refute each carried finding at the same rule, and `report_finding` refuses that rule. So the confirmation was refused, and the quick run's finding stood unanswered.

`carriedFindings` in `packages/pipeline/src/probing.ts` now lists such a finding under `melian/other-defect`. The finding's ID still matches, because `findingFromCall` stores the reported catch-all under the same lens's rule.

The test in `packages/pipeline/test/triage.test.ts`, "lists a carried catch-all finding under the rule the escalated run may report it under", failed before the fix, with the row reading `P1 melian/other-defect:correctness at src/user.ts:7-7`, and passed after it. The change is prompt wording and guards neither trust nor durability, so it owes no mutation inventory.
