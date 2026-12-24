# A basis's policy commit is on the base's history

Amends: [the owed-only round decision](2026-12-19-a-round-acts-on-the-answer-it-rebuilt.md), where a reader reads a round under the policy its basis names

Status: the maintainer's ruling of 2026-12-24, "877 basis policy on base history", given in the coordinator's session and [recorded by the coordinator on issue #877](https://github.com/melian-agent/melian/issues/877#issuecomment-8041209367).

## Problem

A round whose account names a basis is read under the policy commit the basis names, and under no other, by the maintainer's ruling "805 basis policy decides". The account's writer chose that commit. Say a branch adds a commit whose `melian.yaml` drops the correctness lens from the tier, and a round names that commit as its basis policy. Read under it, no lens owes anything, so the round passes, though the base's own policy owes every changed file to correctness.

## Choice

A reader accepts the policy commit a basis names only when that commit is on the history of the base: for a pull request, the base branch's tip; for a range, its base. Any other reads as not reviewed. `RecordedRound` asks the `melian/state` it reads from whether the commit is the base or an ancestor of it, and `melian findings` answers with git's `merge-base --is-ancestor`. A commit git cannot place reads as off the history, so the rule fails closed. An older commit of the base branch still decides its round, under that commit's policy, as "805 basis policy decides" says.

Everything else the owed-only round decision says stands.

## Tests

- A round whose basis names a branch commit that weakens `melian.yaml` reads not reviewed, and passes without the rule.
- A round whose basis names an older commit of the base branch is decided under that commit's policy.
