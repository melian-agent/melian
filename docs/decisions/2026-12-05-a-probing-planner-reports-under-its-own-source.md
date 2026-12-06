# A probing planner reports under its own source

Amends: [A probing planner reports what it reads](2026-12-04-a-probing-planner-reports-what-it-reads.md), item 3, "One ID, one finding", and the item under "What it gives up" on a planner's and a prober's reports at different severities
Amends: [Shared records take a probing planner's source](2026-12-05-shared-records-take-a-probing-planners-source.md), "nothing writes it until the second pull request of issue #713"

Status: ruled by the maintainer on 2026-12-05, in the coordinator's session, in three rulings [the coordinator recorded](https://github.com/melian-agent/melian/issues/713#issuecomment-7431499496) [on issue #713](https://github.com/melian-agent/melian/issues/713#issuecomment-7436691976). The second pull request of [issue #713](https://github.com/melian-agent/melian/issues/713).

## Problem

A level that probes has two reporters: the planner reads the change, and the prober runs attacks. Both reported under one source, `lens.<name>` at `<version>@<level>`, so one finding ID held one report. When both reported a defect, `report_finding` had to keep one report and drop the other. Its rule kept the report that showed the change caused the defect, else the stricter, else the planner's. A planner's pre-existing P1 and a prober's affected P2 stored one P2 finding, and the verifier never judged the other report's failure scenario.

## Decision

1. **The planner reports under a source of its own**, `<version>@<level>@planner`, which [the first pull request](https://github.com/melian-agent/melian/pull/714) taught shared records to accept. The prober reports under the run's own source.
2. **Both reports stand, merged as two lenses' reports are.** The maintainer ruled: "A planner's pre-existing P1 and a prober's affected P2 for one finding merge to P1 and affected, as two lenses' reports do, and the merged finding blocks though neither report alone would. The reverse pairing merges the same way. No cap is added." Asked whether that meant both reports are kept, he answered: "yes, both stand merged". `adjudicate` merges them as it merges any two producers' sightings: the stricter severity, the strongest cause, and every claim.
3. **At equal severity the prober speaks.** The maintainer ruled: "At equal severity the prober's report speaks for the finding, since it rests on a probe." `adjudicate` orders tied sightings by source, and `<version>@<level>` sorts before `<version>@<level>@planner`, so the prober's comes first. A test holds that order.
4. **One function names a run's sources.** `lensSources` returns the run's own source first and, at a level, the planner's. Every reader of a run's sightings lists both: the review's selection, the findings budget, verification's candidates, the notes on findings that rest on no probe, the rerun's clearing, a lens's shared record and the escalation's kept producers. Two readers take the run's own source alone, on purpose: `claimProbes` attaches a probe only to the prober's claim, and an escalation's restatements read only the prober's reports, so a planner's reading never lowers a carried finding, as item 4 of the 2026-12-04 decision says. `lensSource`, which builds one source, is private to its module, so the compiler refuses a new reader that names one source alone. The issue's plan proposed a text guardrail for this; the builder chose the compiler, which needs no list of allowed callers.
5. **The budget counts what either reported, once.** A finding ID either source holds counts once against the run's findings budget, inside `report_finding`'s commit.
6. **No stored version changes.** `LensDocument`'s `spend.found` recorded whether a prober's report kept the planner's or replaced it. Nothing writes or reads it now. It stays in the document's shape, optional, so a document an older Melian wrote still opens, and the document keeps version 1. `addProof`, which attached a kept-over prober's proving hunks to the planner's finding, is deleted: the prober's own sighting now carries them.

## What it gives up

- An older build refuses a shared record set that holds a planner's sighting, as [the first pull request's decision](2026-12-05-shared-records-take-a-probing-planners-source.md) sets out. So this change does not merge until every open branch that runs its own build against shared records holds that pull request.
- The verifier's finder model for a planner's claim is still the prober's, as item 1 of the 2026-12-04 decision says, until [issue #703](https://github.com/melian-agent/melian/issues/703).
