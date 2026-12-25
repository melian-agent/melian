# What the reader's sighting rules settle, and what they leave

Amends: [the decision that a round acts on the answer it rebuilt](2026-12-19-a-round-acts-on-the-answer-it-rebuilt.md), which models the committed verifier route accepts, how a reader learns that a lens has left a file, and which parts are not built yet

Status: built for [issue #873](https://github.com/melian-agent/melian/issues/873), in [pull request #892](https://github.com/melian-agent/melian/pull/892). These are choices of approach, not rulings. The coordinator accepted them, and said which parts wait, on 2026-12-21 and 2026-12-24, in its messages to the builder's session.

## Problem

The earlier decision sets the rule for closing a sighting, and lists a test for each part of it. Building the rule left three things a reader of that decision cannot tell.

First, a judgement applies only while the committed verifier route accepts its claim's model, and the root `melian.yaml` may give the verifier no route of its own. Example: a repository's file routes the heavy, medium and light tiers and sets no `models.verifier`. If a missing route accepted nothing, no claim would ever apply, and every round would ask about every finding again.

Second, the table lists tests for a dismissal that closes a fallen sighting, and nothing builds that dismissal yet.

Third, the decision says a finding whose lens has left the policy for its file is no candidate. It does not say how a reader learns that for a file the change leaves alone. Example: `lens.security` reports a finding in `src/session.ts`, caused by a change to `src/token.ts`, and the base branch then takes the lens off `src/`. A review selects lenses for changed files only, so it never asks which lenses cover `src/session.ts`.

## Decision

**A verifier without a route of its own borrows the tiers.** The committed route is what `ReviewPlan.verifierRoute` in `packages/core/src/plan.ts` runs, since that function decides which model verifies. A `models.verifier` with a model or an `accept` list is the route. Without one, the verifier borrows the heavy, medium and light tiers, and each tier accepts its `accept` list, or its model and fallbacks. `FilePolicies.verifierAccepts` in `packages/pipeline/src/policy-digest.ts` reads that set from the policy commit's root `melian.yaml` alone. The review's own configuration, which a preference file can widen, never adds to it.

**Three rows of the table wait for [issue #889](https://github.com/melian-agent/melian/issues/889).** They are "131a39ba, a fallen sighting dismissed", "Edited after a dismissal" and "Restored after a dismissal". Until that issue builds them, no dismissal closes a fallen sighting, and its finding reads not reviewed.

**A lens that has left the policy is noticed in every file.** The reader names each file outside the change that a finding sits in now. A fallen report's file is followed through renames. `lensNamesByPath` in `packages/pipeline/src/change-lenses.ts` then reads which of the tier's lenses cover each file, from the policy commit alone, that file's own lens folders included. Where no lens of the finding's name covers its file, no claim closes the finding and no verifier is asked. It stays open until a dismissal applies.

The reader fails toward not reviewed. A file the policy was not read for has no lens. Where git cannot say where a fallen report's file went, only a changed file its lens covers keeps the lens in the policy. A lens definition that cannot be read stops the command with no answer.

The maintainer ruled on 2026-12-24, in the coordinator's session, that this part is built here and not in [issue #897](https://github.com/melian-agent/melian/issues/897).

## What this gives up

A model added to a borrowed tier widens which claims apply, as it widens what the verifier may run.
