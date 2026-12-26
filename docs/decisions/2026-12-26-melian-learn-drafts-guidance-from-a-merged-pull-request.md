# PROCESS-10. `melian learn` drafts guidance from a merged pull request's history

This is a direction only. `melian learn "#N"` reads a merged pull request's rounds, comparison, dismissals and fix commits. It computes signals without a model, and prints a draft change to the guidance. Nothing applies it. It runs on demand, after a pull request that took more than four rounds. It is a task, not a lens.

Why: Lessons such as repeated classes of defect were found late, by hand.

Decided: maintainer, date and place not recorded: "review outcome lens, for meta learning from the review pass"; when it runs, 2026-10-21

State: decided in direction only, not built (plan step 25)

Serves: [promise 22](../promises.md).
