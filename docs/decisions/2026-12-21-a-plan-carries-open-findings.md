# A plan carries its open findings

Amends: [the decision that a plan names what it was computed from](2026-12-13-a-plan-names-what-it-was-computed-from.md), which findings the plan lists and what each says

Status: built for [issue #873](https://github.com/melian-agent/melian/issues/873), in [pull request #892](https://github.com/melian-agent/melian/pull/892). The coordinator chose the version bump on 2026-12-21, in its session; it is the coordinator's approach, not a ruling.

## Problem

The plan listed the standing findings, each with the judgements that apply and whether it is a candidate. [The decision that a round acts on the answer it rebuilt](2026-12-19-a-round-acts-on-the-answer-it-rebuilt.md) left a finding undecided while any sighting stays open. Some open findings are no candidate, and some have no standing sighting. The plan said neither.

Example: correctness sights a finding on `a.ts`, then the policy moves correctness to `b.ts` alone and `a.ts` changes. The sighting has fallen, and no lens owes `a.ts` a check for it, so the finding stays open. `melian coverage` printed it as not reviewed. The plan held no row, no finding and no candidate for it, so it read as decided. A standing probing sighting that no claim closed did the same: the plan showed empty judgements and `candidate: false`.

## Decision

The plan, now version 2, lists every finding that stands or has an open sighting. Each finding carries `open`, its open sightings sorted. Each is named by its lens record and its finding's hash, as a claim's `from` names it. A record alone does not name one: a probing run's record can hold its planner's report and its prober's report of one finding, and a claim can close one and leave the other open. A finding with an open sighting is undecided whatever its other fields say.

The version changes because a build that writes version 1 plans is already on `main`. A reader of version 1 would take `candidate: false` with empty judgements as decided. A reader must refuse a plan version it does not know. Nothing reads a plan yet; [issue #805](https://github.com/melian-agent/melian/issues/805)'s reader owes that refusal and its test.

## Consequences

- A plan's bytes now differ between two answers that differ only in which sightings are open, so its hash still binds the answer.
- A version 1 plan written before this change names no open sightings, and no reader may act on it.
