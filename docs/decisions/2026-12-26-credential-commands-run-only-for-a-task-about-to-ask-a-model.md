# CONFIG-10. Credential commands run only for a task about to ask a model, for its concrete route

To unlock a credential is to run the command that yields it, such as a password manager's. Melian unlocks only what a task needs, when it needs it:

- triage: its decision model;
- lenses: their routes, after triage, with any stored escalation;
- the verifier: only once there are candidates to judge;
- the walkthrough: just before its task.

Before any wait, the CLI unlocks the providers of live tasks, through `ReviewHarness.resumedProviders()`. Finished tasks add none.

Melian may read ahead to see what a step will need. The unlock then acts only on what that read found. If the commit finds other work, it writes nothing. The step unlocks every provider it could ask, and commits again.

Why: A repeat review that spent nothing still asked for a password.

Decided: not recorded, except that a builder made the read-ahead rule and the maintainer accepted it 2026-11-16 (cs) (when a credential unlocks is ratified)

Serves: [promise 7, 10](../promises.md).
