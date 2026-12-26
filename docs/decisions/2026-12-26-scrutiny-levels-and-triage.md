# LENS-18. Scrutiny levels and triage

**Levels.** A lens declares `quick`, `careful` and `deep`. Each has a tier, budgets, whether it reads whole functions or hunks, and whether a verifier checks it. A lens with no levels runs `careful`. Policy may give a band, a lowest and a highest level, for each folder. When a change's folders differ, the highest floor and the lowest ceiling apply.

**Triage** is one task in which a cheap model chooses each lens's level. There is one per revision and set of questions. It is offered only levels whose tier has a model with a credential. A lens with no such level, a lens whose default level has no model, or a policy that cannot be read fails the review before any lens runs. If the triage model fails, lenses run at their default level, never at `skip`.

Where no file sets a floor, it is `careful` for every pull request, a writer's included, and for a range whose policy is read from a revision. That lasts until a calibrated decision model answers. A range whose head is checked out keeps `quick`.

**Escalation.** A quick run that reports at or above `triage.escalateAt`, or that a budget ended, runs again at the next level. It never passes the ceiling. The deeper run is handed the findings at or above `escalateAt`. One it restates counts once. One it refutes is dropped. One it does not answer still counts, as the quick run's, until the verifier judges it.

**A cut prompt.** Triage's prompt is cut at 200 KiB. Then triage cannot skip a lens. A skip runs at the lowest level in the lens's band that has a model. `inputCut: true` is stored, joins the key and is noted on each lens's record.

Why: Failing to `skip` would turn an outage into lost coverage. Silence from a deeper run could turn a blocking review into a pass.

Decided: builder or not recorded

Serves: [promise 12, 13, 15](../promises.md).
