# Issue 806: a named round refuses one thing

For [issue #806](https://github.com/melian-agent/melian/issues/806), from a Melian review of the second fix pass, `931acfdaf...e0f74d83b`. Two findings to acknowledge beside the policy notices, of one fault.

The second pass had a named round stop every failure from setting a status. So a policy that no longer loaded left `pending`, or a status set a moment before, where the first form had set `error`. Now only a store that lacks the round does that, by an error of its own type, `NoRoundError`. Any other failure sets `error` again.

[The inventory](2026-12-26-issue-806-named-round-mutants.json) covers `d7e20fd96...2c044a2e4`: ten mutants, all killed, each alone against its named test. The five named tests pass unmutated. A first run showed that nothing named a repository with no shared records at all.
