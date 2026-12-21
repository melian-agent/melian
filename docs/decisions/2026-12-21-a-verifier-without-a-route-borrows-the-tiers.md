# A verifier without a route of its own borrows the tiers

Amends: [the decision that a round acts on the answer it rebuilt](2026-12-19-a-round-acts-on-the-answer-it-rebuilt.md), which models the committed verifier route accepts

Status: built for [issue #873](https://github.com/melian-agent/melian/issues/873), in [pull request #892](https://github.com/melian-agent/melian/pull/892). It is a builder's choice of approach, which the coordinator accepted on 2026-12-21 and took to the maintainer; it is not a ruling.

## Problem

A judgement applies only while the committed verifier route accepts its claim's model. The root `melian.yaml` may give the verifier no route of its own. The earlier decision did not say what the route is then.

Example: this repository's `melian.yaml` routes the heavy, medium and light tiers and sets no `models.verifier`. A claim written by the heavy tier's model would apply nowhere if a missing route accepted nothing, and every finding would be asked again on every round.

## Decision

The verifier's committed route is what `ReviewPlan.verifierRoute` in `packages/core/src/plan.ts` runs, since that function decides which model verifies. A `models.verifier` with a model or an `accept` list is the route. Without one, the verifier borrows the heavy, medium and light tiers, and each tier accepts its `accept` list, or its model and fallbacks. `FilePolicies.verifierAccepts` in `packages/pipeline/src/policy-digest.ts` reads that set from the policy commit's root `melian.yaml` alone. The review's own configuration, which a preference file can widen, never adds to it.

## Consequences

- A claim from any model the borrowed tiers accept keeps applying, so moving a model between those tiers changes nothing.
- A model added to a tier widens what applies, as it widens what the verifier may run.
