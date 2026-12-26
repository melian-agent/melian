# conflict-choice-after-no-choice

Source: [the decision](../../../../docs/decisions-archive/2026-12-04-a-claims-choice-of-severity-is-stated-once.md), Goldens: a report that states no choice of severity leaves one later report at its verdict to state it.

The verifier confirms the claim and states no choice, then confirms it again with a lowering, then replays that call. The first report stands with its reason, and the second adds its lowering. The replay finds that choice stored, changes nothing, and is told the choice is already recorded and the first report stands with its reason.

Scripted only. The finder and the verifier are both the fake model, so the golden tests what Melian does with the report, never what a model says.
