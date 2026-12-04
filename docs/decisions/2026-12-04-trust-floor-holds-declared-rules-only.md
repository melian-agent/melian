# The trust floor holds a trust lens's claim only under a rule the lens declares

Amends: [A verifier cannot clear a protected objection without a maintainer](2026-10-17-trust-floor-exact-rule.md), the protected claims, for a catch-all claim
Amends: [The trust floor covers Melian's probing lens](2026-11-16-trust-floor-covers-the-probing-lens.md), "every claim", for a catch-all claim

Status: ruled by the maintainer on 2026-12-04, on [pull request #659](https://github.com/melian-agent/melian/pull/659#issuecomment-7397903737), as option A.

## Problem

The trust floor holds every claim from `lens.trust-boundary`, `lens.trust-boundary-probes` and `lens.tests` at a minimum: a verifier that lowers or refutes one leaves it needing acknowledgement. That was safe while those lenses reported only under their own rules.

[The decision that lenses report every real defect](2026-11-28-lenses-report-every-real-defect.md) gave every lens `melian/other-defect`, for a defect none of its rules fits. A trust lens now reports defects outside its focus too, stored as `melian/other-defect:<lens>`.

Example: the tests lens meets a wrong error message and reports it under the catch-all at P2. The verifier lowers it to P3, as it would for the correctness lens. The floor holds it at acknowledgement only because the tests lens reported it. A restatement of a dismissed root proposes rather than inherits for the same reason.

## Choice

The floor holds a claim from one of those three checks only when its rule is one the lens declares. A catch-all claim, under `melian/other-defect:<lens>`, is lowered, refuted and restated as any other lens's is. Core's `trustFloorHolds` decides it, and both floors, `Finding.trustFloor` and a restatement's, call it.

A declared rule ID never holds a colon, so no rule a lens declares can take the catch-all's prefix. `untested-behaviour` and `melian/injection-attempt` stay protected from every lens, as before.

## Why

The floor exists to keep a trust objection a verifier might wrongly clear. A defect a trust lens meets outside its own rules is not that objection. Holding it would put a maintainer's read on every such finding, and the same defect from the correctness lens would need none.

## What it costs

A real trust defect a trust lens files under the catch-all, rather than under its own rule, loses the floor. Each trust lens's rules cover its focus, so the catch-all should hold only what falls outside it.
