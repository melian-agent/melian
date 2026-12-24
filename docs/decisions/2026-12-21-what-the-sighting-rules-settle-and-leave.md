# What the reader's sighting rules settle, and what they leave

Amends: [the decision that a round acts on the answer it rebuilt](2026-12-19-a-round-acts-on-the-answer-it-rebuilt.md), which models the committed verifier route accepts, which parts are not built yet

Status: built for [issue #873](https://github.com/melian-agent/melian/issues/873), in [pull request #892](https://github.com/melian-agent/melian/pull/892). These are choices of approach, not rulings. The coordinator accepted them, and said which parts wait, on 2026-12-21 and 2026-12-24, in its messages to the builder's session.

## Problem

The earlier decision sets the rule for closing a sighting, and lists a test for each part of it. Building the rule left three things a reader of that decision cannot tell.

First, a judgement applies only while the committed verifier route accepts its claim's model, and the root `melian.yaml` may give the verifier no route of its own. Example: a repository's file routes the heavy, medium and light tiers and sets no `models.verifier`. If a missing route accepted nothing, no claim would ever apply, and every round would ask about every finding again.

Second, the table lists tests for a dismissal that closes a fallen sighting, and nothing builds that dismissal yet.

Third, the decision says a finding whose lens has left the policy for its file is no candidate. The reader learns which lenses apply from a policy that answers for changed files only.

## Decision

**A verifier without a route of its own borrows the tiers.** The committed route is what `ReviewPlan.verifierRoute` in `packages/core/src/plan.ts` runs, since that function decides which model verifies. A `models.verifier` with a model or an `accept` list is the route. Without one, the verifier borrows the heavy, medium and light tiers, and each tier accepts its `accept` list, or its model and fallbacks. `FilePolicies.verifierAccepts` in `packages/pipeline/src/policy-digest.ts` reads that set from the policy commit's root `melian.yaml` alone. The review's own configuration, which a preference file can widen, never adds to it.

**Three rows of the table wait for [issue #889](https://github.com/melian-agent/melian/issues/889).** They are "131a39ba, a fallen sighting dismissed", "Edited after a dismissal" and "Restored after a dismissal". Until that issue builds them, no dismissal closes a fallen sighting, and its finding reads not reviewed.

**The rule on a lens that has left the policy waits for [issue #897](https://github.com/melian-agent/melian/issues/897) on an unchanged file.** The rule stands whole; the reader meets it for a changed file only. Until that issue builds the rest, a claim still closes a standing sighting on an unchanged file after its lens has left that file's folder, and an unjudged one is a candidate. A fallen sighting of such a file, whose evidence elsewhere changed, is not kept open either. Nothing acts on the reader's answer yet, and that issue blocks [issue #806](https://github.com/melian-agent/melian/issues/806), whose workflow would.

## What this gives up

A model added to a borrowed tier widens which claims apply, as it widens what the verifier may run.
