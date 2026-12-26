# LENS-25. Every model call fails over on limits and content-filter refusals

To fail over is to ask the next model of the route. Four things cause it (`isFailoverError`): a usage limit, a failed login, a transient error and a content-filter refusal. It covers a lens, planner, prober, verifier, reminder, triage and walkthrough. The next model gets wording that hands the work over. Any other failure, or an abort, fails without asking another model.

These do not fail over: an Anthropic refusal with an explanation, Bedrock's `guardrail_intervened`, Gemini's `RECITATION` and image reasons. "A guardrail is a rule the account's owner set, and moving to another provider would step round it."

The lens's record names which models refused and which answered. If all refused, the lens fails and names them. When triage gave no decision, each lens's record says so, and so does a `Reach:` line. Shared records write that caveat as `withheld` until [issue #649](https://github.com/melian-agent/melian/issues/649).

Why: A Codex limit made every round not reviewed.

Decided: maintainer 2026-10-16 (limits, place not recorded), 2026-11-20 (cs) (content filter, [issue #609](https://github.com/melian-agent/melian/issues/609)) and 2026-12-04 (cs) (caveats, the walkthrough limit); triage and walkthrough failover builder, [issue #636](https://github.com/melian-agent/melian/issues/636)

Serves: [promise 10, 12, 13](../promises.md).
