# An escalated run settles its quick run's findings for the reader

Amends: [the coverage reader's rules](2026-12-12-coverage-reader-rules.md), which sightings of an escalated run count
Amends: [the decision that a round acts on the answer it rebuilt](2026-12-19-a-round-acts-on-the-answer-it-rebuilt.md), a quick run's sighting its escalation did not keep

Status: built for [issue #901](https://github.com/melian-agent/melian/issues/901), and closes [issue #790](https://github.com/melian-agent/melian/issues/790), which asks for this rule. It is an approach, not a ruling.

## Problem

A lens at `quick` that reports a severe finding, or whose budget ends, runs again at the next level. The deeper run restates each finding it was handed, refutes it, or leaves it standing. The review's own verdict counts only what that left. The coverage reader counted every report of both runs.

Example: a quick run reports F, and the careful run restates it. The verifier judges the careful run's report, and its claim names that report alone. The quick run's report of F stays open, since no claim names it. So every file is covered, the finding is judged, and the round still reads not reviewed. When the careful run refutes F, the quick report alone brings it back for the verifier to judge.

## Decision

Of a run that escalated, the reader counts only the findings its record lists as `kept`. The rest are the deeper run's: it reported them itself, or refuted them, or they were too mild to be handed over, and the review's verdict drops those too. A dropped report leaves no candidate, no open finding and no debt.

- **The deeper run's record must be there.** The reader drops a report only when a round names, beside the quick run's record, a record of the run the escalation moved to. Otherwise nothing shows what became of the report, and every one counts.
- **An injection still voids.** A run that met an injection attempt covers nothing, whatever the deeper run made of the report. The reader asks every sighting for that, dropped ones included.

## What this gives up

A mild finding a quick run reported beside a severe one is lost to the reader, as it is to the review's own verdict.
