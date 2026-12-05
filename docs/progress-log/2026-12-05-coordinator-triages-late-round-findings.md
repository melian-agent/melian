# Decision: the coordinator triages late-round findings

[The decision](../decisions/2026-12-05-coordinator-triages-late-round-findings.md) lets the coordinator turn a late lens finding into a follow-up issue. The finding must have been reported at P2 or lower by every lens, lie in lines a fix commit added after the first reviewed head, and come from a round after the second fix round. A protected source, a mutation, static or guardrail finding, and anything the coordinator is unsure of stay the maintainer's. The triage is a comment on the pull request, never a dismissal, and the coordinator reads the finding's full claims first. `AGENTS.md` states the rule.

It changes who may triage a finding into a follow-up, not who may dismiss. It changes no code, and no file here guards trust or durability.
