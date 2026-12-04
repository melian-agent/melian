# The trust floor holds the trust lenses' catch-all claims, and not the tests lens's

Amends: [A verifier cannot clear a protected objection without a maintainer](2026-10-17-trust-floor-exact-rule.md), the protected claims, for a `lens.tests` catch-all claim
Amends: [The trust floor covers Melian's probing lens](2026-11-16-trust-floor-covers-the-probing-lens.md), "every claim", for a `lens.tests` catch-all claim

Status: ruled by the maintainer on 2026-12-04, in the coordinator's session, as option d, and [recorded on pull request #659](https://github.com/melian-agent/melian/pull/659#issuecomment-7403077892). It replaces his ruling of that morning, option A, which held a claim from these checks only under a rule the lens declares.

## Problem

The trust floor holds every claim from `lens.trust-boundary`, `lens.trust-boundary-probes` and `lens.tests` at a minimum: a verifier that lowers or refutes one leaves it needing acknowledgement, and a restatement of a dismissed root proposes rather than inherits.

[The decision that lenses report every real defect](2026-11-28-lenses-report-every-real-defect.md) gave every lens `melian/other-defect`, for a defect none of its rules fits, stored as `melian/other-defect:<lens>`. That morning's rule let the floor drop those catch-all claims, so a wording slip the tests lens met would not need a maintainer's read.

The round on `61848c503` showed what that cost. The trust-boundary lens's checklist asks for nine things none of its six declared rules covers, an unauthorised or stale writer among them. Example: a change adds a write path that accepts a second, untrusted writer's record. The trust-boundary lens finds it, files it under the catch-all at P1, and the verifier, persuaded by the change's own comments, refutes it. With no floor the refuted claim drops out and the status passes; a restatement of a dismissed root inherits the dismissal with no maintainer step.

## Choice

The floor holds every claim from `lens.trust-boundary` and `lens.trust-boundary-probes`, catch-all included. It holds a `lens.tests` claim only under a rule that lens declares: its catch-all claim, `melian/other-defect:tests`, is lowered, refuted and restated as any other lens's is. `untested-behaviour` and `melian/injection-attempt` stay protected from every lens, as before. Core's `trustFloorHolds` decides it, and both floors, `Finding.trustFloor` and a restatement's, call it.

A repository lens that extends `trust-boundary` under another name, say `my-trust`, stores its claims under its own check, `lens.my-trust`, which `trustFloorChecks` does not name. The floor holds none of its claims, declared rule or catch-all, apart from `untested-behaviour` and `melian/injection-attempt`, as before this pull request. The floor names Melian's own checks, and a repository's lens joins it only by a decision, as the probing lens did.

## Why

The floor exists to keep a trust objection a verifier might wrongly clear. The trust lenses' rules do not cover every trust defect their checklists ask for, so their catch-all holds trust objections too. The tests lens's catch-all holds defects outside its focus, which a verifier may lower as it would the correctness lens's.

## What it costs

A defect outside trust that a trust lens files under its catch-all needs a maintainer's read once the verifier lowers or refutes it. The coordinator measured the volume before the ruling: the trust lenses filed 11 catch-all findings in ten holdout reviews, the tests lens one.
