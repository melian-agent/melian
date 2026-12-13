# A dismissal holds only at the entries it states

Amends: [the decision that a dismissal carries to a restatement](2026-11-08-dismissal-carries-to-restatement.md), condition 3: the root's stated entries must hold now
Amends: [the decision that a shared dismissal holds only at its own revision](2026-11-20-a-shared-dismissal-holds-only-at-its-own-revision.md), a dismissal that states no entries holds nowhere
Amends: [the dismissal decision](2026-10-04-dismissal.md), when the host's lifecycle reopens a dismissal

Status: the maintainer's ruling R3, given on 2026-12-12 in the coordinator's session and recorded [on issue #775](https://github.com/melian-agent/melian/issues/775#issuecomment-7649734409): "if the code for the original finding has changed, e.g. the new finding is on a different code, then it is a new finding, and the previous dismissal is irrelevant." Applying it to the lifecycle and `RecordedRound` as well as inheritance is in [the plan](https://github.com/melian-agent/melian/issues/775#issuecomment-7649757747) the coordinator accepted, for [issue #799](https://github.com/melian-agent/melian/issues/799). The wording below is the builder's.

## Problem

[The coverage reader](2026-12-12-coverage-reader-rules.md) applies a dismissal only while each file it cites, and each file that mitigates it, is at the entries the dismissal stated. Three older readers on the host decide by the trigger alone: the lifecycle that reopens a dismissal, inheritance through restatement, and `RecordedRound`. So the host and the reader disagree.

Example: a finding on `a.ts` cites `lib/x.ts`, and the maintainer dismisses it. A push changes `lib/x.ts` and leaves `a.ts` alone. The trigger is unchanged, so the host keeps the dismissal. The reader shows the finding live: the code it rests on changed.

## Decision

A dismissal holds only while all of these are true:

1. It states entries. A dismissal recorded with no kind, and so with no entries, holds nowhere. Its finding shows again until the maintainer dismisses it again with `--kind`.
2. Each file it cites is at the entries it stated, and so is each file that mitigates it, read now from the clone.
3. The finding's sighting cites exactly the files the dismissal cites.

Each reader applies these on top of its own rules, so none holds a dismissal the reader would not apply:

- **The lifecycle.** A review reopens a dismissed finding sighted at its revision when the trigger rule or any condition above says so.
- **Inheritance.** A restated finding inherits a root's dismissal only while the root's stated entries hold now and every file the restatement cites is one the root cites. A restatement after a change to the root's cited files is a new finding, as R3 rules.
- **`RecordedRound`.** A version 1 dismissal record holds nowhere. A version 2 record holds only while its stated entries hold and its finding's sightings cite exactly its files.

`sameEntries` in `packages/pipeline/src/file-coverage.ts` is the one comparison all four use, and `dismissalHolds` in `packages/pipeline/src/findings.ts` holds the three conditions.

## Why

One rule decides whether a dismissal applies, so a host and a reader of shared records cannot disagree about a finding. The rule follows R3: a dismissal answered the code it cited, and only that code.

## What this gives up

- Every dismissal made before Melian asked for a kind shows again at its next review on the host. The pull request that builds this counts them in the maintainer's stores.
- A restatement no longer inherits after a fix push that touched the root's file. Most restatements came after such a push, so most need a dismissal of their own again.
