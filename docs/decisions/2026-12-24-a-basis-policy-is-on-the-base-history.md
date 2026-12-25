# A basis's policy commit is on the base's history

Amends: [the owed-only round decision](2026-12-19-a-round-acts-on-the-answer-it-rebuilt.md), where a reader reads a round under the policy its basis names

Status: the maintainer's ruling of 2026-12-24, "877 basis policy on base history", given in the coordinator's session and [recorded by the coordinator on issue #877](https://github.com/melian-agent/melian/issues/877#issuecomment-8041209367).

## Problem

A round whose account names a basis is read under the policy commit the basis names, and under no other, by the maintainer's ruling "805 basis policy decides". The account's writer chose that commit. Say a branch adds a commit whose `melian.yaml` drops the correctness lens from the tier, and a round names that commit as its basis policy. Read under it, no lens owes anything, so the round passes, though the base's own policy owes every changed file to correctness.

## Choice

A reader accepts the policy commit a basis names only when that commit is on the history of the base. For a pull request that is the base branch's tip. For a range it is the base the range names, never the merge base, which can sit on the head's own line. Any other reads as not reviewed.

Being an ancestor of the base is not enough. A pull request can hold one commit that weakens `melian.yaml` and a later one that restores it. Once it merges, the weak commit is an ancestor of the base branch, though the branch itself was never at it. So the commit must be one the branch was once at, which git calls its first-parent history. A merge queue lands a group as one merge commit for each pull request, each the branch's tip in turn, so each one counts. The coordinator chose this reading on 2026-12-25, [on issue #877](https://github.com/melian-agent/melian/issues/877#issuecomment-8053842734). It is not a ruling, and it is only ever stricter than the ruling's words.

`RecordedRound` asks the `melian/state` it reads from, and `melian findings` answers with git's `rev-list --first-parent`, with any grafts file off. A commit that list lacks reads as not reviewed, so the rule fails closed, in a clone too shallow to hold the commit too. An older commit of the base branch still decides its round, under that commit's policy, as "805 basis policy decides" says.

## What first-parent history cannot show

The rule holds where every merge into the base makes a merge commit or a squash commit, as this repository's merge queue does. A rebase merge copies a pull request's commits onto the base in one push, so a commit that weakened `melian.yaml` sits on the first-parent line though the branch was never at it. A fast-forward of the base to a merge whose first parent is the feature branch does the same. Git cannot tell either from a commit the branch was at.

The coordinator [chose on 2026-12-25](https://github.com/melian-agent/melian/issues/877#issuecomment-8059331466) to keep the rule and name this limit. It is a choice, not a ruling. The gap gives nobody a new power: only a writer the base trusts can put such a round in `melian/state`, and that writer could put a false passing round there directly. [Issue #911](https://github.com/melian-agent/melian/issues/911) would close it with GitHub's own list of pushes to the branch.

## What a later dismissal closes

The owed-only round decision says that a finding no verifier can judge reads not reviewed until a dismissal closes it, and that a round's dismissals come from the tip its reader reads. It does not say what a dismissal made after a round does to a sighting that round left open. The coordinator read the rule on 2026-12-25: such a dismissal closes the sighting in the old round too, so the round is decided. This is a reading of that decision, not a ruling. Without it, one round written before the dismissal would hold its revision at not reviewed until a push, since every round of a revision stands until [issue #395](https://github.com/melian-agent/melian/issues/395).

The dismissal must hold under the reader's own rule, against every sighting of the finding the round counts. One that no longer holds closes nothing. It closes only sightings that stand. A fallen sighting stays open until [issue #889](https://github.com/melian-agent/melian/issues/889) lets a dismissal name one.

Everything else the owed-only round decision says stands.

## Tests

- A round whose basis names a branch commit that weakens `melian.yaml` reads not reviewed, and passes without the rule.
- A round whose basis names an older commit of the base branch is decided under that commit's policy, which differs from the base's own.
- A commit a merge brought in is refused, though the merge restored the policy. A merge commit in the middle of a queue's group is accepted. A pull request into another branch than the default one is held to its own base branch. A range whose merge base is one of the head's own commits is held to the branch it names.
- A dismissal made after a round closes a standing sighting nothing judged, and the round passes. One that answered other lines closes nothing, and a fallen sighting of the same finding stays open.
