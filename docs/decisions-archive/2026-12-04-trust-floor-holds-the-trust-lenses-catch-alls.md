# The trust floor holds every catch-all claim of the checks it names

Status: ruled by the maintainer on 2026-12-04, in the coordinator's session, and [recorded on pull request #659](https://github.com/melian-agent/melian/pull/659). It replaces his two earlier rulings of that day: option A, which held a claim from these checks only under a rule the lens declares, and option d, which held the trust lenses' catch-all claims and not the tests lens's.

## Problem

The trust floor holds every claim from `lens.trust-boundary`, `lens.trust-boundary-probes` and `lens.tests` at a minimum: a verifier that lowers or refutes one leaves it needing acknowledgement, and a restatement of a dismissed root proposes rather than inherits.

[The decision that lenses report every real defect](2026-11-28-lenses-report-every-real-defect.md) gave every lens `melian/other-defect`, for a defect none of its rules fits, stored as `melian/other-defect:<lens>`. This pull request first let the floor drop those catch-all claims, so a wording slip a protected lens met would not need a maintainer's read.

The round on `61848c503` showed what that cost. The trust-boundary lens's checklist asks for nine things none of its six declared rules covers, an unauthorised or stale writer among them. Example: a change adds a write path that accepts a second, untrusted writer's record. The trust-boundary lens finds it, files it under the catch-all at P1, and the verifier, persuaded by the change's own comments, refutes it. With no floor the refuted claim drops out and the status passes; a restatement of a dismissed root inherits the dismissal with no maintainer step. The round on `acd9e206b` raised the same objection for the tests lens's catch-all, which then still dropped out.

## Choice

The floor is as it was before this pull request. It holds every claim from the three checks `trustFloorChecks` names, whatever its rule, catch-all included. `untested-behaviour` and `melian/injection-attempt` stay protected from every lens. Both floors, `Finding.trustFloor` and a restatement's, read `trustFloorChecks`, and nothing reads the rule of a claim from those checks.

A repository lens that extends `trust-boundary` under another name, say `my-trust`, stores its claims under its own check, `lens.my-trust`, which `trustFloorChecks` does not name. The floor holds none of its claims, declared rule or catch-all, apart from `untested-behaviour` and `melian/injection-attempt`, as before this pull request. A repository's lens joins the floor only by a decision, as the probing lens did.

## Why

The floor exists to keep an objection a verifier might wrongly clear. A protected lens's rules do not cover every defect its checklist asks for, so its catch-all holds such objections too. An exemption for one lens's catch-all is a rule to keep, test and explain, and it saves little.

## What it costs

A defect outside a protected lens's focus that it files under its catch-all needs a maintainer's read once the verifier lowers or refutes it. The coordinator measured the volume: the trust lenses filed 11 catch-all findings in ten holdout reviews, the tests lens one.
