# The prober's reminder names each failed probe it left open

Status: ruled by the maintainer on 2026-11-28, in the coordinator's session ("Agree"), as the coordinator recorded on [issue #660](https://github.com/melian-agent/melian/issues/660). The ruling chose option A, and let the builder land B first if A proved more than a small change. This decision records B. [Issue #669](https://github.com/melian-agent/melian/issues/669) holds A.

Amends: [2026-11-17-a-failed-probe-needs-a-finding.md](2026-11-17-a-failed-probe-needs-a-finding.md), its builder's choice of one sentence for both kinds of unanswered attack

## Problem

A prober's first probe of an attack fails for a reason of its own, such as a wrong import path. The prober fixes the probe, runs it again, and the second run passes. The first probe is never closed. The rule of 2026-11-17 leaves the attack unanswered, the reminder repeats the rule, and the lens ends with `its prober left attack 3 with no finding on a probe that failed, nor a probe that passed or a skip`. The message is false, since a probe of attack 3 passed. The reminder never named the probe the prober had to answer. Seven of the last thirty measurement reviews read `not reviewed` for this cause.

## Choice

- The rule stands. A failed probe is answered only by a finding resting on it or by closing it.
- The prober's one reminder gives a line for each failed probe it left open: `Probe p12 of attack 3 failed, and you neither reported a finding on it nor closed it.` When a probe of that attack passed, the line names the last one and says it does not answer the failed probe. The reminder then says how to answer such a probe. Attacks that no probe showed anything for, and that no skip answered, get their own line.
- A lens that still leaves a probe open ends, as before. Its record names each open probe the way the reminder does, `its prober left probe p12 of attack 3 unanswered: it failed, and the prober neither reported a finding on it nor closed it, though probe p15 of that attack passed`. It names the attacks no probe showed anything for apart from these.
- The builder chose these:
  - The lens task's stored outcome gains an optional `probing.left`, the open probes with the passing probe of each one's attack. The task keeps version 9. An outcome stored before the field existed reaches only `runStands`, which reads its record's status alone, and it reads as an empty list there. A copied run must read ran, so no such outcome's record is shown.
  - One reminder covers every open probe, a line for each, rather than one reminder per probe. The cost stays one turn.
  - The passing probe named is the last conclusive probe of the attack that exited 0. A probe that showed nothing, such as one a signal ended, is never named.

## What it gives up

A prober that ignores the reminder still costs the review its lens. Under A, the verifier would judge an open probe instead, and the lens would finish.
