# LENS-22. The verifier may lower one step, never raise or re-scope

"A lowering is one step: P1 to P2, or P2 to P3." It needs a verdict of `confirmed` or `plausible`, and evidence with at least one location at the head. The verifier may never lower:

- a P0;
- to `nit`, or to a severity the path's table resolves `silent`;
- an injection attempt;
- a finding from a static check or guardrail, or a defect a static, guardrail or mutation check also reported.

It shows as "P3, lowered from P2" with its reason. The lens's own severity stays stored. Only the language-model verifier may lower. `report_verdict` checks every limit here. Adjudication checks one again: if the policy then in force would silence the lowered severity, the lens's own severity stands. A merged defect takes the highest severity among its claims after lowering, and a claim nobody judged keeps its own.

The verifier never raises a severity. Its answer on whether the failure was there before the change is stored and decides nothing ([FINDING-4](2026-12-26-cause-comes-from-location-alone.md)).

**"Pre-existing, important"** lists old findings whose lens severity is P0 or P1. Each is listed once per finding ID per pull request. It resolves at `advisory` at least, never blocks, and stays out of the host's counts when only that floor lifted it.

Why: A verifier needs a way to correct severity that cannot silence a finding. Letting it move a finding into the change by names in text drew a new bypass in each of five reviews of [PR #116](https://github.com/melian-agent/melian/pull/116).

Decided: re-scoping retired by the maintainer 2026-11-08, a builder's session, [issue #228](https://github.com/melian-agent/melian/issues/228); "Pre-existing, important" reads his words "if important", date and place not recorded; lowering not recorded

Serves: [promise 3, 14, 19](../promises.md).
