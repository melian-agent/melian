# The coordinator triages late-round findings

Amends: [what the coordinator may do for the maintainer](2026-11-28-what-the-coordinator-may-do-for-the-maintainer.md), "Choice", which allows the coordinator one act only; this adds a second, for lens findings at P2 or lower after a pull request's second fix round

The maintainer ruled on 2026-12-05, in the coordinator's session, after the coordinator put the problem below and three options to him. He answered "a".

## Problem

Under the current rule, every finding above advisory waits for the maintainer to read it. A round reads new code hardest, and each fix pass adds code. The rewritten lenses report much more, as intended, so each round returns five to ten new findings in the last fix's code, mostly real, mostly minor, mostly lowered by the verifier to P2 or P3. A reviewer tuned for recall will always find something in new code, so "a round with nothing above advisory" may never come.

Four pull requests were in that loop on 2026-12-05. Host rounds and cost since the day before:

| Pull request | Rounds | Cost | Findings still to acknowledge |
| --- | --- | --- | --- |
| [#648](https://github.com/melian-agent/melian/pull/648) | 5 | about $95 | 5 |
| [#678](https://github.com/melian-agent/melian/pull/678) | 2 | $45 | 19 |
| [#700](https://github.com/melian-agent/melian/pull/700) | 3 | $38 | 9 |
| [#693](https://github.com/melian-agent/melian/pull/693) | 3 | $32 | 1 |

Only #693 had converged.

## The rule

After a pull request's second fix round, a finding the verifier left at P2 or lower, that no reviewer rates as changing a verdict, a trust decision or stored data, becomes a follow-up issue by the coordinator's triage, recorded on the pull request with the finding quoted. The maintainer still reads every P1, every policy notice, every trust-floor finding and anything he is unsure of.

This is a second act for the coordinator, beside dismissing an equivalent mutant. The limits:

- It never applies on a pull request the coordinator wrote, as for the first act.
- P1 and above stay the maintainer's.
- Every policy notice, every trust-floor finding (one a lens's minimum resolution holds at acknowledge) and every injection flag stay the maintainer's, as the 2026-11-28 decision says.
- A finding the coordinator is unsure of stays the maintainer's.
- The coordinator's comment on the pull request begins "Coordinator:", quotes each triaged finding and links its follow-up issue. It does not present the triage as the maintainer's ruling.

The coordinator's interpretation, not the ruling's: the coordinator records each triage on the host as a dismissal whose reason names the follow-up issue, since that is how a host round honours it. A round on the pull request's own head then no longer holds a status on that finding, and the follow-up issue keeps it.

## What it costs

The maintainer's own words: the coordinator makes calls that are the maintainer's today, and a wrong call lands a real defect on `main` with an issue against it. The issue is the safeguard: the finding is quoted, tracked and open.

## Options not taken

- **Keep the rule and batch each round's findings into one list for the maintainer.** It cuts messages and not the reading. Each round would still need his read before the pull request moves.
- **Raise the bar so only P1 and trust-floor findings wait on a person.** This changes Melian's own resolution table, so it belongs with the severity discussion in [issue #691](https://github.com/melian-agent/melian/issues/691). The coordinator recommended it as the later answer, once measured, and the triage rule now as the interim one.
