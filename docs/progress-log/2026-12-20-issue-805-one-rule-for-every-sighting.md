# Issue #805: one rule for every sighting

Rounds 8, 9 and 10 each found a new instance of one class: a finding that no applying claim judges either slipped out or had no way to end. The coordinator applied the convergence rule, and this pass writes the class as one rule in [the decision](../decisions/2026-12-19-a-round-acts-on-the-answer-it-rebuilt.md) instead of fixing more instances.

The rule: each open sighting of a finding is closed on its own. A standing sighting is closed by a claim whose `from` names it, with its own probes if it probes, or by a dismissal that applies to it. A fallen sighting is closed as the coverage reader's `changedFinding` debt ends. A finding is decided only when every open sighting is closed; anything else reads not reviewed. Main's debt, from the fixed-finding decision, already kept a fallen sighting's file owed, so the silent-rerun instance never slipped out on main.

Three parts await the maintainer's answer, which the coordinator asked for on 2026-12-20: closing per sighting rather than by exact `from` equality, a dismissal that names a fallen sighting, which amends the fixed-finding decision, and the refuting-claim clause from the review of pull request #868. Each instance is now an example and a test row, by the finding ID of the round that raised it.

The pass also fixes two defects round 10 found. A plan at an older store commit is refused once a record of the changeset has landed since, which the relay already required, and `relied` lists the dismissals that apply and the accounts of the rounds it names. It merges `main` for the fixed-finding decision it amends. No round runs on it, by the coordinator's direction, until the maintainer answers.
