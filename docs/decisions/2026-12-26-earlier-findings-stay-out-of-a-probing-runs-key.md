# Earlier findings stay out of a probing run's key, and base decisions stay in

Amends: [the decision on what a probing run attaches by](2026-11-09-probing-attach-key.md), the planner's decisions at base are in the key

Status: the coordinator's choice of 25 December 2026, on [issue #921](https://github.com/melian-agent/melian/issues/921). It is not a ruling. The exclusion of earlier findings is older: the maintainer accepted it on 13 November 2026.

## Problem

A lens that runs experiments reads what earlier reviews reported. The decision of 9 November keeps those findings out of what its run is reused by. When a run's key came to hold its whole prompt, they came back in. So a dismissal ran every experiment again on unchanged code.

## Decision

- **The earlier findings are left out of the key.** The planner still reads them. They say what was reported before, not what the code is, so an old answer still answers the same question.
- **The decisions at base stay in the key.** The same sentence of 9 November left them out too. They change only with the base commit, which the key holds anyway, so keeping them changes nothing.

## What it gives up

A planner that would have planned a different attack after reading a new earlier finding is not asked again on the same code.
