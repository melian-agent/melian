# The coordinator triages late-round findings

Amends: [an Actions round sets melian/review](2026-11-07-actions-round-sets-melian-review.md), the maintainer's read before the queue, for a triaged finding
Amends: [what the coordinator may do for the maintainer](2026-11-28-what-the-coordinator-may-do-for-the-maintainer.md), "Choice", which allows the coordinator one act only; this adds a second, for lens findings reported at P2 or lower, in lines a fix commit added, after a pull request's second fix round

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

## The rule as ruled

After a pull request's second fix round, a finding the verifier left at P2 or lower, that no reviewer rates as changing a verdict, a trust decision or stored data, becomes a follow-up issue by the coordinator's triage, recorded on the pull request with the finding quoted. The maintainer still reads every P1, every policy notice, every trust-floor finding and anything the coordinator is unsure of.

## The rule as it now stands

The maintainer tightened the rule the same day, 2026-12-05, in the coordinator's session, after reading three reviews of the first draft: Codex's adversarial review, Melian's round and a review of record. Those reviews found the wording too loose in six ways. The rule is now:

1. **Lens findings only.** Mutation survivors, static findings, guardrail findings and policy notices stay the maintainer's. The delegation to dismiss an equivalent mutant is unchanged.
2. **Severity is the highest any lens reported for the finding**, before the verifier lowered it. The finding qualifies only if that was P2 or lower. A finding any lens reported at P1 or above stays the maintainer's, whatever the verifier did.
3. **Only a finding caused by lines a fix commit added after the pull request's first reviewed head**, compared by location against `<first reviewed head>..HEAD`, and only from a round after the second fix round. Any other finding stays the maintainer's, whatever the round count.
4. **Protected sources stay the maintainer's.** They are defined by source, not by the floor's effect: every finding with a claim from `lens.trust-boundary`, `lens.trust-boundary-probes` or `lens.tests`, or with the rule `untested-behaviour` or `melian/injection-attempt`. This replaces the earlier "trust-floor finding".
5. **No dismissal.** A triage is a comment on the pull request, by the coordinator, beginning "Coordinator:". It quotes the finding with its ID and links the follow-up issue. Nothing is written to Melian's store, so the finding stays listed and no record says a person dismissed it.
6. **Whose ratings count** for "changes a verdict, a trust decision or stored data": the finding's own claims, the verifier's reason and the review of record. If any of them says so, or the coordinator is unsure, the finding stays the maintainer's.
7. **What the coordinator reads first.** The round comment of an Actions round does not carry a finding's other merged claims, their lenses and rules, or their severities before lowering. Before triaging, the coordinator reads the finding's full claims, each claim's source and reported severity, and the verifier's reason from a host round at the same head (`melian findings --json` on the host's store). When it cannot, the finding stays the maintainer's.

The rule never applies on a pull request the coordinator wrote, as for the first act, and the coordinator's comment does not present the triage as the maintainer's ruling.

### Why no dismissal

`melian dismiss` records the git author, which is the maintainer's login, so a dismissal would say the maintainer made a call the coordinator made. A human dismissal is also a root that later restatements of the finding inherit, as [the restatement decision](2026-11-08-dismissal-carries-to-restatement.md) sets out, which would count a real defect out in later rounds.

What follows: a workflow round's `melian/review` does not fail on an acknowledge finding, by [the actions-round decision](2026-11-07-actions-round-sets-melian-review.md), so a pull request queues on that status with the triaged finding still listed. A host round's status would still list the finding as unresolved. A builder never decides that a finding was triaged. The coordinator tells it, in a message from its session, which findings it triaged, as it relays the maintainer's reads today. The comment on the pull request is the record, not the authority, since builders, the coordinator and the maintainer share one login and a comment prefix proves nothing.

### A judgement, knowingly

Rule 6 is a judgement the coordinator makes. It knowingly relaxes the principle of [the 2026-11-28 decision](2026-11-28-what-the-coordinator-may-do-for-the-maintainer.md) that a delegation is safe only where a written proof decides it. The maintainer accepted that cost in his ruling: "I make calls that are yours today, and a wrong call lands a real defect on main with an issue against it."

This decision changes who reads an acknowledge finding before the queue, for a triaged finding only. It leaves the restatement decision and what `melian dismiss` means untouched. It amends the 2026-11-28 decision's choice of what the coordinator may do.

### What it covers

With these limits the rule covers a minority of late findings. The severity discussion in [issue #691](https://github.com/melian-agent/melian/issues/691) remains the real answer.

## What it costs

The maintainer's own words: the coordinator makes calls that are the maintainer's today, and a wrong call lands a real defect on `main` with an issue against it. The issue is the safeguard: the finding is quoted, tracked and open.

## Options not taken

- **Keep the rule and batch each round's findings into one list for the maintainer.** It cuts messages and not the reading. Each round would still need his read before the pull request moves.
- **Raise the bar so only P1 and trust-floor findings wait on a person.** This changes Melian's own resolution table, so it belongs with the severity discussion in [issue #691](https://github.com/melian-agent/melian/issues/691). The coordinator recommended it as the later answer, once measured, and the triage rule now as the interim one.
