# The verifier is its route's first model

Amends: [the subscription verifier decision](2026-10-08-verifier-on-codex-subscription.md), its preference for another family within the chosen route and its family notices: the route keeps its own order, and only the finder's own model moves last and earns a notice
Amends: [the restored verifier clauses](2026-11-08-restore-verifier-clauses.md), "another family first" and the stored, derived and printed family: a planned model stores its catalogue name instead, and doctor prints no family
Amends: [the restored credentials clauses](2026-11-08-restore-credentials-clauses.md), "a different family from its finder when available": each candidate's verifier is the first credentialed model of its route that is not the finder's own
Amends: [A trust-boundary level that runs probes](2026-11-07-trust-boundary-level-that-probes.md), "judged against the prober's family too": a probing run's verifier route puts the prober's own model last, and no family is judged
Amends: [A probing planner reports what it reads](2026-12-04-a-probing-planner-reports-what-it-reads.md), item 1's "the planner's own family may judge it": the planner's own model may judge it, since only the prober's model moves last, and no family is judged

Status: the maintainer said "drop the family preference" on 2026-12-12, in the coordinator's session. The guard against the finder's own model, and its notice, are the coordinator's choice of approach on [issue #766](https://github.com/melian-agent/melian/issues/766), not a ruling.

## Problem

The plan sent each claim to a verifier of another model family where its route allowed, to guard against two models of one family sharing a misreading. So a claim a Claude lens wrote went to Terra, and one a GPT lens wrote went to Sonnet, whatever order the committed route gave.

The verifier never sees the lens's conversation, only the claim and its evidence, so it brings a different context whatever its family. The parity loop verified the same lens runs, all on Opus, once with Terra and once with Sonnet, on eight merged pull requests. Sonnet carried 14 real defects above advisory to Terra's 13, and carried 6 false claims to Terra's 9. A same-family verifier that passed false claims would have carried more. The counts are small, and model, family and effort are mixed in them.

## The rule

1. A candidate's verifier route keeps its own order: the route's entries, then its `accept` entries, credentialed only.
2. A model that is the finder's own moves to the end of the route. It is never removed, so a route whose only model is the finder's still verifies.
3. The plan tells the same model by its catalogue name through `sameModel`, so one model under Bedrock's or OpenRouter's provider counts as the finder's own. A plan stored before it kept that name tells only the same reference.
4. Wherever the finder's own model could judge, first or after failover, the plan prints a notice: `ok`, "by the maintainer's choice", when the verifier's committed route accepts the model, and `warn` otherwise. Nothing blocks on it. A failover notice names every model that must fail first.
5. A merged claim is guarded against its speaker's model alone, as before.
6. A stored plan's optional `family` still loads, and nothing reads it.

## Consequences

The finder and the route are in the verification candidate's key, so a reordered route asks each verification again once. An old verification is never reused for a route it did not have.
