# conflict-none-then-lowering

Source: [the decision](../../../../docs/decisions-archive/2026-12-04-a-claims-choice-of-severity-is-stated-once.md), Goldens: once a report states a choice of severity, no later report at its verdict lowers the claim.

The verifier confirms the claim with lower "none", then confirms it again with a lowering the fence would take. The first report's choice stands, so the second is refused and says why, and the claim keeps the lens's severity.

Scripted only. The finder and the verifier are both the fake model, so the golden tests what Melian does with the report, never what a model says.
