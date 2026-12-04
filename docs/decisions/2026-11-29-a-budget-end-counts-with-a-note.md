# A budget's end counts the lens, with a note

Status: ruled by the maintainer on 2026-11-28 and 2026-11-29, in the coordinator's session, for [issue #656](https://github.com/melian-agent/melian/issues/656). The removal of `budget.ended`, and the rule for a failed probe left unanswered, recorded on [pull request #670](https://github.com/melian-agent/melian/pull/670#issuecomment-7253814407), are the maintainer's rulings of 2026-11-29 too. That a run which stopped short never stands for reuse is the maintainer's ruling of 2026-11-30, in the coordinator's session, recorded on [pull request #670](https://github.com/melian-agent/melian/pull/670#issuecomment-7263124895).

Amends: [2026-10-08-every-findings-cap-leaves-review-not-reviewed.md](2026-10-08-every-findings-cap-leaves-review-not-reviewed.md), a capped lens records `ran` with a note, never `ended`
Amends: [2026-10-04-lens-budgets.md](2026-10-04-lens-budgets.md), a lens a token or tool budget ended records `ran` with its ending, and `budget.ended` is removed
Amends: [2026-11-08-restore-lens-boundaries-clauses.md](2026-11-08-restore-lens-boundaries-clauses.md), the clauses restored from 2026-10-07: the reason naming the budget and the lenses that could have handed defects now sits on a `ran` record
Amends: [2026-10-23-coverage-ledger-and-delta-review.md](2026-10-23-coverage-ledger-and-delta-review.md), rule 3: a lens a budget ended records `ran` and still covers nothing for its files
Amends: [2026-11-13-design-lens-tool-budget-400.md](2026-11-13-design-lens-tool-budget-400.md), its reason: a lens cut by its budget now counts with a note, so the round is reviewed
Amends: [2026-11-07-trust-boundary-level-that-probes.md](2026-11-07-trust-boundary-level-that-probes.md), "one it still leaves ends the lens, and the review is not reviewed": an attack the prober's own budget stopped it reaching counts with a note
Amends: [2026-11-16-an-attack-needs-a-probe-that-shows-something.md](2026-11-16-an-attack-needs-a-probe-that-shows-something.md), "An attack still unanswered after the reminder ends the lens": not when the prober's own budget ended first
Amends: [2026-11-16-finished-probing-runs-are-reused.md](2026-11-16-finished-probing-runs-are-reused.md), its list of what makes a record read ended: a budget's end no longer does, and the table below says which open attacks do

## Problem

A lens that reached any budget left the whole review not reviewed. A findings budget of 8 cut a careful lens short on a large change, and its seven siblings' findings then counted for nothing: the verdict read `not reviewed`, the status failed, and the round had to run again with a larger budget. On a token or tool budget the same held unless the level set `budget.ended: count`.

Example: a round on a record-only branch read `not reviewed` with `lens.conventions ended at careful: its findings budget of 8 ran out`, as a learning in AGENTS.md records. Hand-written records carry many P3 writing-rule breaches, so the lens spent its budget on them. Every other lens had finished, and none of their findings counted until the round ran again with a raised budget.

A budget is there to bound cost. It is not evidence that the change went unreviewed: every finding the lens reported was verified, and the other lenses read their whole scope.

## Choice

- Every findings budget is 50, at every level, in both lens trees and in core's default. It is a safety limit, not a sampling cap.
- A lens that reaches its findings, tools or tokens budget at any level records `ran`. Its record keeps `budgetEnded` and `capped` and a reason saying what it did not reach: the budget, the lenses that could have handed it defects, and any attack its prober left open.
- The review keeps and verifies every finding the lens reported, counts the other lenses' findings, and never reads `not reviewed` for this cause.
- A quick lens a budget ended still escalates to its next level where the band allows, as it did before.
- The note shows in the rendered review, on the lens's line as "stopped short", in the published review body, and in the `melian round` comment. Each shows the same line, from core's `describeStoppedShort`, which names every attack the prober never reached.
- The `melian/review` description, from `melian publish` and the `melian round` workflow alike, ends "; 1 lens stopped short" or "; N lenses stopped short" when any lens stopped short, on a passing status too, by the maintainer's ruling of 2026-11-29, recorded on [pull request #670](https://github.com/melian-agent/melian/pull/670#issuecomment-7253814407). It decides nothing about pass or fail.
- A lens still records `ended` when standards it was given were left out of its instructions, when its prober left a failed probe unanswered, as the next section says, or when its prober left an attack open with no budget spent.

## A probe left unanswered

A budget's end is a cost control, but a probe that failed is evidence. Example: a prober runs a probe of attack 1, the probe fails, and the prober's tools budget ends before it reports a finding on that probe or closes it. The probe says something may be wrong, and nothing in the review answers it.

- A lens whose prober left a failed probe unanswered records `ended`, whatever budget stopped it, the findings budget included. Its record names each such probe as [the reminder decision](2026-11-29-the-reminder-names-each-open-probe.md) has it: `its prober left probe p12 of attack 3 unanswered: it failed, and the prober neither reported a finding on it nor closed it`.
- An attack the prober never reached, because the prober's own budget stopped it first, counts with a note, as any budget's end does. The note names the attack.
- Any other open attack still ends the lens. The planner's budget and the findings budget do not stop the prober: it has budget left, is reminded, and can still answer.
- A run that ended this way never stands for reuse: `runStands` reads the record's status, so the next review asks the lens again.
- A run that stopped short never stands for reuse either, though it counts for its own review, by the maintainer's ruling of 2026-11-30. Its record carries `budgetEnded` or `capped`, and `runStands` refuses either, so the next review asks the lens again with the whole budget.

### When an open attack counts

One function, `openAttacks` in `packages/pipeline/src/review.ts`, implements this table. `lensRecord` reads it, and `runStands` reads `lensRecord`, so the record and reuse cannot disagree. Each row is an attack the prober left with neither a skip nor a probe that showed anything.

| The attack | Lens status | Note on the lens's line | Stands for reuse |
| --- | --- | --- | --- |
| Never reached, because the prober's own budget ended | `ran` | stopped short: the budget, and `its prober left attack N with no probe that showed anything, nor a skip` | no |
| Behind a failed probe the prober left unanswered, whatever budget ended | `ended` | `its prober left probe pN of attack N unanswered: it failed, …` | no |
| Left open while the prober had budget left, after its reminder | `ended` | `its prober left attack N with no probe that showed anything, nor a skip` | no |
| Left open after the findings budget ran out, the prober's budget unspent | `ended` | the findings budget, and the attack, as the row above | no |
| Left open after the planner's budget ended, the prober's budget unspent | `ended` | the planner's budget, and the attack, as the row above | no |

The first row's reuse cell is the maintainer's ruling of 2026-11-30: a run that stopped short never stands, though its record reads `ran`. `runStands` refuses a record with `budgetEnded` or `capped`, and a prober's own budget end always sets the record's `budgetEnded`. The prober's own budget end is stored on the lens task's probing outcome as `budgetEnded`. An outcome an earlier build stored has none, so its open attack ends the lens, which fails closed.

### The lens record

A shared lens record carries the attacks its prober never reached, so a reader of `melian/state` rebuilds the verdict the review printed. Lens payload version 2 adds `unreached` to the lens's check: the attack numbers, or `null` for none. Problem: version 1 had no such field, so a round read back from its records lost the stopped-short note's attacks, and a version 1 reader's strict schema refuses any field it does not know. Solution: the writer writes version 2, and today's reader reads version 1 under the old schema, whose check has no `unreached`. `test/fixtures/lens-payload-v1/` holds records main's build wrote at `90c90a143`, and `review-records-main.test.ts` reads them back and stands their round.

An older build refuses a version 2 lens record: its schema allows only `v: 1`. A record store's `list` checks envelopes alone, so such a build still lists `melian/state`. `RecordedRound.refusal` then refuses each round that names a version 2 lens record, with "its records fail their checks", so that build never stands on such a round, and its relay refuses a batch that holds one. Before this change merges, every Actions round runs main's build and writes version 1, so nothing on `melian/state` changes. After it merges, Actions rounds write version 2 and read both. Only a host or branch still on an older build meets a version 2 record, and it fails closed. [Pull request #536](https://github.com/melian-agent/melian/pull/536) takes version 3.

## `budget.ended`

The lens-file key `budget.ended: count | incomplete` is gone, by the maintainer's ruling of 2026-11-29, in the coordinator's session, recorded on [issue #656](https://github.com/melian-agent/melian/issues/656). Every lens a budget ends now counts as run, so the key has nothing left to decide. A lens file that still sets it, at the top level or at any level, fails to load. The error names the file and the key, says a lens that reaches a budget always counts as run with a note, and says to remove it, so `melian doctor` and every review show the fix. Melian's own lens files do not set it.

## Coverage

The coverage ledger, still being built, counts a line covered for a lens only when the lens's record is `ran`. A lens a budget ended now records `ran`, but it may have stopped before it read every line delivered to it. So the ledger keeps the rule the 2026-10-23 decision set: a record with `budgetEnded` or `capped` covers nothing for its files, and a delta round reviews them again. The rule fails closed; a review counts the lens, and coverage does not.

## What it gives up

A lens that stops at a budget may have left a defect unreported, and the review can pass without it. The note says so, and the rendered review and the round comment both show it. The maintainer accepted that in exchange for reviews whose other findings always count. A run a budget stopped is never reused, so the next review pays for that lens again in full. A run that stood under a smaller budget is not reused under the larger one, since the budget is part of the lens version.
