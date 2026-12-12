# The verifier is its route's first model

Amends: [the subscription verifier decision](2026-10-08-verifier-on-codex-subscription.md), its preference for another family within the chosen route and its family notices: the route keeps its own order, and only the finder's own model moves last and earns a notice
Amends: [the restored verifier clauses](2026-11-08-restore-verifier-clauses.md), "another family first" and the printed family: a planned model stores its catalogue name beside the derived family, and doctor prints no family
Amends: [the restored credentials clauses](2026-11-08-restore-credentials-clauses.md), "a different family from its finder when available": each candidate's verifier is the first credentialed model of its route that is not the finder's own
Amends: [A trust-boundary level that runs probes](2026-11-07-trust-boundary-level-that-probes.md), "judged against the prober's family too": a probing run's verifier route puts the prober's own model last, and no family is judged
Amends: [A probing planner reports what it reads](2026-12-04-a-probing-planner-reports-what-it-reads.md), item 1's "the verifier is chosen against the prober's model" and "the planner's own family may judge it": a claim the planner reports by reading is guarded against the planner's model, and no family is judged
Amends: [A probing planner reports under its own source](2026-12-05-a-probing-planner-reports-under-its-own-source.md), "What it gives up", "the verifier's finder model for a planner's claim is still the prober's": it is the planner's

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
6. In a probing run, the speaker's source says which role wrote its claim: a planner reports under `<version>@<level>@planner`, by [the decision of 2026-12-05](2026-12-05-a-probing-planner-reports-under-its-own-source.md). A claim the planner reported by reading is guarded against the planner's model, and a probe-backed claim against the prober's. Each is the model its record names as having answered, and the role route's first model when the record names none, as for a run that failed after reporting whose planner never failed over. No stored field is added.
7. A plan still writes each model's derived `family`, as `main` did before this decision, so an older build reads a newer plan as it did and no stored version changes. Nothing in this build reads it. The maintainer chose this on 2026-12-12, in the coordinator's session, over bumping the three containers that store a plan.

## Consequences

The finder and the route are in the verification candidate's key, so a reordered route asks each verification again once. An old verification is never reused for a route it did not have.

The guard is only as good as `sameModel`, and it blocks nothing, so a miss costs a missing notice or a needless demotion, never a verdict. `sameModel` merges two models when their names differ only in punctuation or a vendor prefix: "Cohere: Command R (08-2024)" and "Command R+ (08-2024)" both become "command r", so a different model is demoted needlessly. It splits one model whose providers word its name differently: Bedrock's "AU Anthropic Claude Opus 4.6" and Anthropic's "Claude Opus 4.6" compare unequal, so the finder's own model can stay first with no notice. [Issue #771](https://github.com/melian-agent/melian/issues/771) takes up model identity.

The plan's notice names as finders the models of the tiers the lenses' levels run on, which hold a planner's. A prober on a tier no level runs on is not among them, since the stored plan records no prober's tier, so its own model can judge a probe-backed claim with no notice.
